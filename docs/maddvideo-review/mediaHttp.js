// REVIEW ONLY. Explicitly enabled, framework-neutral media HTTP boundary.
// No live route, storage configuration, or browser credentials.
const operations = new Map([["/api/media/list", "list"], ["/api/media/play", "play"], ["/api/media/upload", "upload"]]);
const bearer = /^Bearer [A-Za-z0-9_.-]{20,8192}$/;
const identifier = /^[A-Za-z0-9_-]{1,128}$/;
const uploadId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const uploadHeaders = ["x-medicalcare-patient", "x-media-operation", "x-media-type", "x-media-name"];
const maxJson = 2048;
const maxUpload = 32 * 1024 * 1024;
function strictOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value ? value : null;
  } catch { return null; }
}
function responseHeaders(origin) {
  return {
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
    Vary: "Origin", ...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
  };
}
function json(status, body, origin, extra = {}) {
  return new Response(JSON.stringify(body), { status, headers: {
    ...responseHeaders(origin), "Content-Type": "application/json", ...extra,
  } });
}
const deny = (status, origin, extra) => json(status, { error: "MEDIA_UNAVAILABLE" }, origin, extra);
const encodingAllowed = request => ["", "identity"].includes(request.headers.get("Content-Encoding") ?? "");
function lengthOf(request, max) {
  const raw = request.headers.get("Content-Length");
  if (raw === null) return {};
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) return { status: 400 };
  const length = Number(raw);
  return length > max ? { status: 413 } : length === 0 ? { status: 400 } : { length };
}
async function jsonBody(request, signal) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("Content-Type") ?? "")) return { status: 415 };
  const declared = lengthOf(request, maxJson);
  if (declared.status) return declared;
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 };
  const cancel = () => { try { void reader.cancel().catch(() => {}); } catch { /* fail closed */ } };
  const output = new Uint8Array(maxJson);
  let total = 0;
  try {
    signal.addEventListener("abort", cancel, { once: true });
    for (;;) {
      if (signal.aborted) { cancel(); return { status: 409 }; }
      const { done, value } = await reader.read();
      if (signal.aborted) return { status: 409 };
      if (done) break;
      if (!(value instanceof Uint8Array)) { cancel(); return { status: 400 }; }
      if (value.length > maxJson - total) { cancel(); return { status: 413 }; }
      output.set(value, total); total += value.length;
    }
    if (declared.length !== undefined && total !== declared.length) return { status: 400 };
    return { body: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(output.subarray(0, total))) };
  } catch { return { status: 400 }; }
  finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
}
function readArguments(operation, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = operation === "list" ? ["patientId", "offset", "limit"] : ["patientId", "mediaId", "start", "end"];
  if (!Object.keys(value).every(key => keys.includes(key)) || typeof value.patientId !== "string" || !identifier.test(value.patientId)) return null;
  if (operation === "play" && (typeof value.mediaId !== "string" || !identifier.test(value.mediaId))) return null;
  if (keys.slice(operation === "list" ? 1 : 2).some(key => Object.hasOwn(value, key) && !Number.isSafeInteger(value[key]))) return null;
  return Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
}
function uploadArguments(request, maxBytes) {
  const patientId = request.headers.get("X-MedicalCare-Patient") ?? "";
  const operationId = request.headers.get("X-Media-Operation") ?? "";
  const mediaType = request.headers.get("X-Media-Type") ?? "";
  const contentType = request.headers.get("Content-Type") ?? "";
  const name = request.headers.get("X-Media-Name") ?? "";
  const length = lengthOf(request, maxBytes);
  if (length.status) return length;
  if (!identifier.test(patientId) || !uploadId.test(operationId) ||
      !["video", "image", "audio"].includes(mediaType) || !/^(video|image|audio)\/[a-z0-9.+-]{1,40}$/.test(contentType) ||
      name.length > 2048 || !request.body) return { status: 400 };
  let originalName;
  try { originalName = decodeURIComponent(name); } catch { return { status: 400 }; }
  if (originalName.length > 512 || Array.from(originalName).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return { status: 400 };
  return { args: { patientId, operationId, mediaType, contentType, originalName, contentLength: length.length, body: request.body } };
}
// Services are private trusted adapters; only explicit safe response headers
// cross this boundary, and error payloads are never forwarded.
function readResponse(result, operation, origin) {
  if (!(result instanceof Response)) return deny(503, origin);
  if (![200, 206, 416].includes(result.status)) return deny([400, 403, 409, 503].includes(result.status) ? result.status : 503, origin);
  if ((operation === "list" && result.status !== 200) || (operation === "play" && result.status === 200)) return deny(503, origin);
  const headers = responseHeaders(origin);
  for (const key of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Content-Disposition"]) {
    const value = result.headers.get(key); if (value !== null) headers[key] = value;
  }
  // Browser fetch callers need access to the authenticated range metadata.
  headers["Access-Control-Expose-Headers"] = "Content-Range, Content-Length, Accept-Ranges";
  return new Response(result.body, { status: result.status, headers });
}
export function createMediaHttp({ apiOrigin, mediaOrigin, readService, uploadService, admit,
  enabled = false, timeoutMs = 30_000, maxBytes = maxUpload } = {}) {
  const api = strictOrigin(apiOrigin), media = strictOrigin(mediaOrigin);
  const ready = enabled === true && api && media &&
    typeof readService?.list === "function" && typeof readService?.play === "function" &&
    typeof uploadService === "function" && typeof admit === "function" &&
    Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 120_000 &&
    Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= maxUpload;
  return async function handle(request, { clientKey } = {}) {
    if (!ready) return deny(503);
    const url = new URL(request.url), operation = operations.get(url.pathname);
    if (url.origin !== api || url.search || url.hash || !operation) return deny(404);
    if (request.headers.get("Origin") !== media) return deny(403);
    if (request.method === "OPTIONS") {
      const allowed = ["authorization", "content-type", ...(operation === "upload" ? uploadHeaders : [])];
      const asked = (request.headers.get("Access-Control-Request-Headers") ?? "").toLowerCase().split(",").map(x => x.trim()).filter(Boolean);
      if (request.headers.get("Access-Control-Request-Method") !== "POST" || !asked.every(x => allowed.includes(x))) return deny(403, media);
      return new Response(null, { status: 204, headers: {
        ...responseHeaders(media), "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": allowed.join(", "),
        Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
      } });
    }
    if (request.method !== "POST") return deny(405, media, { Allow: "POST, OPTIONS" });
    const authorization = request.headers.get("Authorization") ?? "";
    if (!bearer.test(authorization)) return deny(401, media);
    if (typeof clientKey !== "string" || !clientKey || clientKey.length > 256) return deny(503, media);
    if (!encodingAllowed(request)) return deny(415, media);
    if (request.signal.aborted) return deny(409, media);
    const controller = new AbortController();
    let cancel, timer;
    const stopped = new Promise(resolve => {
      cancel = () => { controller.abort(); resolve(deny(409, media)); };
      request.signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => { controller.abort(); resolve(deny(504, media)); }, timeoutMs);
    });
    const signal = controller.signal;
    const work = async () => {
      try {
        // Gateway key is trusted context; caller headers cannot supply it.
        const admission = await admit({ operation, clientKey, signal });
        if (signal.aborted) return deny(409, media);
        if (admission !== true) return deny(admission === false ? 429 : 503, media);
        if (operation === "upload") {
          const parsed = uploadArguments(request, maxBytes);
          if (parsed.status) return deny(parsed.status, media);
          const result = await uploadService({ ...parsed.args, authorization, signal });
          if (signal.aborted) return deny(409, media);
          if (result?.ok !== true) return deny([400, 403, 409, 413, 415, 503].includes(result?.status) ? result.status : 503, media);
          const id = typeof result.mediaId === "number" && Number.isSafeInteger(result.mediaId) && result.mediaId >= 0 ? String(result.mediaId) : result.mediaId;
          return typeof id === "string" && identifier.test(id) ? json(200, { mediaId: id }, media) : deny(503, media);
        }
        const parsed = await jsonBody(request, signal);
        if (signal.aborted) return deny(409, media);
        if (parsed.status) return deny(parsed.status, media);
        const args = readArguments(operation, parsed.body);
        if (!args) return deny(400, media);
        const result = await readService[operation]({ ...args, authorization, signal });
        if (signal.aborted) return deny(409, media);
        return readResponse(result, operation, media);
      } catch { return deny(503, media); }
    };
    try { return await Promise.race([stopped, work()]); }
    finally { clearTimeout(timer); request.signal.removeEventListener("abort", cancel); }
  };
}
