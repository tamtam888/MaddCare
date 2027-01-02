// REVIEW ONLY. Browser client contract, not wired into either active app.
// A separate verified handoff must supply the patient context. No persistent
// storage, direct storage URLs, signed links, or legacy fallback.
const id = /^[A-Za-z0-9_-]{1,128}$/;
const token = /^[A-Za-z0-9_.-]{20,8192}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const maxRange = 4 * 1024 * 1024, maxUpload = 32 * 1024 * 1024, maxJson = 256 * 1024;
const formats = {
  video: ["video/webm", "video/mp4", "video/quicktime"],
  audio: ["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav"],
  image: ["image/jpeg", "image/png", "image/webp"],
};
const fail = () => new Error("MEDIA_RETRY_REQUIRED");
const validId = value => typeof value === "string" && id.test(value);
function originOf(value) {
  try { const url = new URL(value); if (url.protocol === "https:" && value === url.origin) return value; }
  catch { /* fail closed */ }
  throw fail();
}
function validSize(value) { return Number.isSafeInteger(value) && value >= 0; }
async function boundedBytes(response, max, signal) {
  const length = response.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/.test(length) || !validSize(Number(length)) || Number(length) > max)) throw fail();
  const reader = response.body?.getReader();
  if (!reader) throw fail();
  const chunks = [];
  let total = 0;
  const cancel = () => { try { void reader.cancel().catch(() => {}); } catch { /* fail closed */ } };
  try {
    signal.addEventListener("abort", cancel, { once: true });
    for (;;) {
      if (signal.aborted) { cancel(); throw fail(); }
      const { done, value } = await reader.read();
      if (signal.aborted) throw fail();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.length > max - total) { cancel(); throw fail(); }
      chunks.push(value.slice()); total += value.length;
    }
    if (length !== null && total !== Number(length)) throw fail();
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
  } finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
}
async function readJson(response, signal) {
  if (response.status !== 200 || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get("Content-Type") ?? "")) throw fail();
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await boundedBytes(response, maxJson, signal)));
}
function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
export function createPrivateMediaClient({ apiOrigin, patientId, getIdentity, getEpoch, getSession,
  fetchImpl = globalThis.fetch, timeoutMs = 35_000 } = {}) {
  const origin = originOf(apiOrigin);
  if (!validId(patientId) || typeof getIdentity !== "function" || typeof getEpoch !== "function" ||
      typeof getSession !== "function" || typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 || timeoutMs > 120_000) throw fail();
  const actor = getIdentity()?.userId, epoch = getEpoch();
  if (typeof actor !== "string" || !actor || epoch === undefined || epoch === null) throw fail();
  let disposed = false;
  const pending = new Set();
  const assertCurrent = signal => {
    if (disposed || signal?.aborted || getEpoch() !== epoch || getIdentity()?.userId !== actor) throw fail();
  };
  async function request(operation, body, headers, decode, callerSignal) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    let timer, stop;
    pending.add(controller);
    try {
      if (callerSignal?.aborted) abort();
      else callerSignal?.addEventListener("abort", abort, { once: true });
      assertCurrent(controller.signal);
      timer = setTimeout(abort, timeoutMs);
      const cancelled = new Promise((_, reject) => {
        stop = () => reject(fail());
        controller.signal.addEventListener("abort", stop, { once: true });
      });
      const work = async () => {
        const { data, error } = await getSession();
        const session = data?.session;
        assertCurrent(controller.signal);
        if (error || session?.user?.id !== actor || typeof session.access_token !== "string" ||
            !token.test(session.access_token) || !Number.isFinite(session.expires_at) ||
            session.expires_at * 1000 <= Date.now()) throw fail();
        const response = await fetchImpl(origin + "/api/media/" + operation, {
          method: "POST", headers: { ...headers, Authorization: "Bearer " + session.access_token },
          body, credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
          signal: controller.signal,
        });
        assertCurrent(controller.signal);
        if (!(response instanceof Response) || response.redirected ||
            (response.url && new URL(response.url).origin !== origin) ||
            response.headers.get("Location") !== null) throw fail();
        const result = await decode(response, controller.signal);
        assertCurrent(controller.signal);
        return result;
      };
      const result = await Promise.race([cancelled, work()]);
      assertCurrent(controller.signal);
      return result;
    } catch { throw fail(); }
    finally {
      clearTimeout(timer);
      if (stop) controller.signal.removeEventListener("abort", stop);
      controller.abort(); // release any unread transport body on failure
      callerSignal?.removeEventListener("abort", abort);
      pending.delete(controller);
    }
  }
  const jsonRequest = (operation, args, decode, signal) => request(operation,
    JSON.stringify({ patientId, ...args }), { "Content-Type": "application/json" }, decode, signal);
  return {
    dispose() {
      disposed = true;
      for (const controller of pending) controller.abort();
      pending.clear();
    },
    async list({ offset = 0, limit = 50, signal } = {}) {
      if (!validSize(offset) || offset > 1000000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw fail();
      return jsonRequest("list", { offset, limit }, async (response, active) => {
        const result = await readJson(response, active);
        if (!exactKeys(result, ["media", "nextOffset"]) || !Array.isArray(result.media) || result.media.length > limit ||
            !(result.nextOffset === null || result.nextOffset === offset + limit)) throw fail();
        const seen = new Set();
        const media = result.media.map(item => {
          if (!exactKeys(item, ["id", "mediaType", "originalName", "createdAt"]) || !validId(item.id) || seen.has(item.id) ||
              !Object.hasOwn(formats, item.mediaType) || typeof item.originalName !== "string" || item.originalName.length > 255 ||
              !(item.createdAt === null || (typeof item.createdAt === "string" && Number.isFinite(Date.parse(item.createdAt))))) throw fail();
          seen.add(item.id);
          return { id: item.id, mediaType: item.mediaType, originalName: item.originalName, createdAt: item.createdAt };
        });
        return { media, nextOffset: result.nextOffset };
      }, signal);
    },
    async readRange({ mediaId, mediaType, start = 0, end = maxRange - 1, signal } = {}) {
      if (!validId(mediaId) || !Object.hasOwn(formats, mediaType) || !validSize(start) ||
          !validSize(end) || end < start || end - start >= maxRange) throw fail();
      return jsonRequest("play", { mediaId, start, end }, async (response, active) => {
        if (response.status !== 206) throw fail();
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range") ?? "");
        if (!match) throw fail();
        const [first, last, size] = match.slice(1).map(Number);
        const type = response.headers.get("Content-Type");
        if (![first, last, size].every(validSize) || size <= 0 || first !== start || first >= size ||
            last !== Math.min(end, size - 1) || !formats[mediaType].includes(type)) throw fail();
        const bytes = await boundedBytes(response, last - first + 1, active);
        if (bytes.length !== last - first + 1) throw fail();
        return { bytes, start: first, end: last, totalSize: size, contentType: type };
      }, signal);
    },
    async upload({ blob, mediaType, operationId, originalName = "", signal } = {}) {
      if (!(blob instanceof Blob) || !Object.hasOwn(formats, mediaType) || !formats[mediaType].includes(blob.type) ||
          blob.size <= 0 || blob.size > maxUpload || typeof operationId !== "string" || !uuid.test(operationId) ||
          typeof originalName !== "string" || originalName.length > 512) throw fail();
      let encoded;
      try { encoded = encodeURIComponent(originalName); } catch { throw fail(); }
      if (encoded.length > 2048) throw fail();
      return request("upload", blob, { "Content-Type": blob.type, "X-MedicalCare-Patient": patientId,
        "X-Media-Operation": operationId, "X-Media-Type": mediaType, "X-Media-Name": encoded },
      async (response, active) => {
        const result = await readJson(response, active);
        if (!exactKeys(result, ["mediaId"]) || !validId(result.mediaId)) throw fail();
        return { mediaId: result.mediaId };
      }, signal);
    },
  };
}
