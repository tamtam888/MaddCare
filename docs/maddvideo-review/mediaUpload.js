// REVIEW ONLY. No active route, live storage, database or browser credentials.
import { createHash, randomUUID } from "node:crypto";

const patientPattern = /^[A-Za-z0-9_-]{1,128}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const formats = Object.freeze({
  "image/jpeg": { kind: "image", ext: "jpg", signature: b => starts(b, [255,216,255]) },
  "image/png": { kind: "image", ext: "png", signature: b => starts(b, [137,80,78,71,13,10,26,10]) },
  "image/webp": { kind: "image", ext: "webp", signature: b => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") },
  "video/webm": { kind: "video", ext: "webm", signature: b => starts(b, [26,69,223,163]) },
  "video/mp4": { kind: "video", ext: "mp4", signature: b => ascii(b, 4, "ftyp") },
  "video/quicktime": { kind: "video", ext: "mov", signature: b => ascii(b, 4, "ftyp") },
  "audio/webm": { kind: "audio", ext: "webm", signature: b => starts(b, [26,69,223,163]) },
  "audio/ogg": { kind: "audio", ext: "ogg", signature: b => ascii(b, 0, "OggS") },
  "audio/mp4": { kind: "audio", ext: "m4a", signature: b => ascii(b, 4, "ftyp") },
  "audio/wav": { kind: "audio", ext: "wav", signature: b => ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE") },
  "audio/mpeg": { kind: "audio", ext: "mp3", signature: b => ascii(b, 0, "ID3") || (b.length >= 2 && b[0] === 255 && (b[1] & 224) === 224) },
});
function starts(bytes, prefix) {
  return bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value);
}
function ascii(bytes, offset, value) {
  return bytes.length >= offset + value.length && Array.from(value).every((char, index) => bytes[offset + index] === char.charCodeAt(0));
}
const deny = status => ({ ok: false, status, error: "MEDIA_UPLOAD_UNAVAILABLE" });
const validMediaId = value => (typeof value === "string" && patientPattern.test(value)) ||
  (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
const sameActor = (a,b) => a && b && a.userId === b.userId && a.therapistId === b.therapistId && a.role === b.role;
function displayName(value, kind) {
  // Keep a protected display label, not a storage key. Drop path and controls.
  const cleaned = typeof value === "string" ? Array.from(value.slice(0, 512)).filter(c =>
    c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127 && !"/\\".includes(c)
  ).join("").trim().slice(0, 120) : "";
  return cleaned || (kind === "image" ? "Image" : "Recording");
}
async function readBounded(body, maxBytes, expectedLength, signal) {
  if (!body || typeof body.getReader !== "function") return { status: 400 };
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  // Cancel a pending read immediately, without awaiting an untrusted producer's
  // cancel completion. A disconnected/stalled upload must not hold private bytes.
  const cancel = () => { try { void reader.cancel().catch(() => {}); } catch { /* reject safely */ } };
  try {
    signal?.addEventListener("abort", cancel, { once: true });
    for (;;) {
      if (signal?.aborted) { cancel(); return { status: 409 }; }
      const { done, value } = await reader.read();
      if (signal?.aborted) return { status: 409 };
      if (done) break;
      if (!(value instanceof Uint8Array)) { cancel(); return { status: 400 }; }
      if (value.byteLength > maxBytes - total) { cancel(); return { status: 413 }; }
      if (!value.byteLength) continue;
      total += value.byteLength;
      chunks.push(new Uint8Array(value));
    }
    if (signal?.aborted) return { status: 409 };
    if (!total || (expectedLength !== undefined && total !== expectedLength)) return { status: 400 };
    const bytes = new Uint8Array(total);
    let position = 0;
    for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
    return { bytes };
  } catch { return { status: signal?.aborted ? 409 : 400 }; }
  finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

// Required staging contracts:
// reserve atomically binds (verified user, patient, operationId) to fingerprint
// and unique server uploadId/path. Only matching published retry returns mediaId.
// publish atomically makes only the matching pending row visible in the catalog.
// privateStorage.putNew writes only the reserved object, NEVER overwrites.
// inspect must sandbox-parse/scan the complete file, verify tracks/MIME, and
// return true only for approved safe content. Signature sniffing alone is not enough.
// A pending row/object is never exposed by the read path. Unknown outcomes are
// left private for reconciliation, not deleted or automatically overwritten.
export function createMediaUploadService({
  authorize, staging, privateStorage, inspect, maxBytes = 32 * 1024 * 1024,
  enabled = false,
} = {}) {
  const ready = enabled === true && typeof authorize === "function" &&
    typeof staging?.reserve === "function" && typeof staging?.publish === "function" &&
    typeof privateStorage?.putNew === "function" && typeof inspect === "function" &&
    Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 32 * 1024 * 1024;
  async function actorFor(authorization, patientId) {
    const result = await authorize({ authorization, patientId, operation: "upload" });
    const a = result?.actor;
    return result?.ok === true && result.patientId === patientId && typeof a?.userId === "string" && a.userId &&
      typeof a.therapistId === "string" && /^\d{9}$/.test(a.therapistId) &&
      ["therapist", "admin"].includes(a.role) ? a : null;
  }
  return async function upload({
    authorization, patientId, operationId, contentType, mediaType, originalName,
    contentLength, body, signal,
  } = {}) {
    if (!ready) return deny(503);
    if (typeof patientId !== "string" || !patientPattern.test(patientId) ||
        typeof operationId !== "string" || !uuid.test(operationId) ||
        typeof contentType !== "string" || !Object.hasOwn(formats, contentType)) return deny(400);
    const format = formats[contentType];
    if (mediaType !== format.kind) return deny(415);
    if (contentLength !== undefined && (!Number.isSafeInteger(contentLength) || contentLength <= 0)) return deny(400);
    if (contentLength > maxBytes) return deny(413);
    const active = () => !signal?.aborted;
    try {
      const actor = await actorFor(authorization, patientId);
      if (!actor) return deny(403);
      if (!active()) return deny(409);
      const read = await readBounded(body, maxBytes, contentLength, signal);
      if (!read.bytes) return deny(read.status);
      const bytes = read.bytes;
      if (!format.signature(bytes) || await inspect({ bytes: bytes.slice(), contentType, mediaType }) !== true) return deny(415);
      if (!active()) return deny(409);
      if (!sameActor(actor, await actorFor(authorization, patientId))) return deny(403);
      if (!active()) return deny(409);
      const digest = createHash("sha256").update(bytes).digest("hex");
      const name = displayName(originalName, format.kind);
      const fingerprint = createHash("sha256").update(JSON.stringify([digest, contentType, mediaType, name, bytes.length])).digest("hex");
      const uploadId = randomUUID(), path = patientId + "/" + uploadId + "." + format.ext;
      const binding = { patientId, userId: actor.userId, operationId: operationId.toLowerCase(), fingerprint };
      const reservation = await staging.reserve({ ...binding, uploadId, path, digest, contentType,
        mediaType, originalName: name, size: bytes.length });
      if (reservation?.state === "published") {
        if (!validMediaId(reservation.mediaId)) return deny(503);
        if (!active()) return deny(409);
        if (!sameActor(actor, await actorFor(authorization, patientId))) return deny(403);
        if (!active()) return deny(409);
        return { ok: true, mediaId: reservation.mediaId };
      }
      if (reservation?.state === "pending" || reservation?.state === "conflict") return deny(409);
      if (reservation?.state !== "new" || reservation.uploadId !== uploadId) return deny(503);
      if (!active()) return deny(409);
      if (!sameActor(actor, await actorFor(authorization, patientId))) return deny(403);
      if (!active()) return deny(409);
      if (await privateStorage.putNew({ path, bytes, contentType, digest, ifAbsent: true }) !== true) return deny(503);
      if (!active()) return deny(409);
      if (!sameActor(actor, await actorFor(authorization, patientId))) return deny(403);
      if (!active()) return deny(409);
      const published = await staging.publish({ ...binding, uploadId, path, digest });
      if (published?.state !== "published" || !validMediaId(published.mediaId)) return deny(503);
      if (!active()) return deny(409);
      if (!sameActor(actor, await actorFor(authorization, patientId))) return deny(403);
      if (!active()) return deny(409);
      return { ok: true, mediaId: published.mediaId };
    } catch {
      // No raw clinical bytes, filenames, identities, paths or exceptions in errors.
      return deny(503);
    }
  };
}
