// REVIEW ONLY: no live routes, no browser storage credentials.
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const maxRange = 4 * 1024 * 1024;
const mimeTypes = {
  video: new Set(["video/mp4", "video/webm", "video/quicktime"]),
  image: new Set(["image/jpeg", "image/png", "image/webp"]),
  audio: new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav", "audio/x-wav"]),
};
const headers = {
  "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
};
const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { ...headers, "Content-Type": "application/json" } });
const deny = status => json(status, { error: "MEDIA_UNAVAILABLE" });
function normalizedId(id) {
  const value = typeof id === "number" && Number.isSafeInteger(id) && id >= 0 ? String(id) : id;
  return typeof value === "string" && idPattern.test(value) ? value : null;
}
const isControl = char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127;
function safeRow(row, patientId, mediaId) {
  const id = normalizedId(row?.id);
  if (!row || row.patient_id !== patientId || !id || (mediaId !== undefined && id !== mediaId) ||
      typeof row.media_type !== "string" || !Object.hasOwn(mimeTypes, row.media_type) ||
      typeof row.file_path !== "string") return null;
  const parts = row.file_path.split("/");
  // Existing paths must be reviewed, never rebuilt from a browser-provided filename.
  if (parts.length !== 2 || parts[0] !== patientId || !parts[1] || parts[1].length > 512 ||
      ["..", "."].includes(parts[1]) || /[\\%?#]/u.test(parts[1]) || Array.from(parts[1]).some(isControl)) return null;
  return {
    id, mediaType: row.media_type, path: row.file_path,
    originalName: typeof row.original_name === "string" ? Array.from(row.original_name).filter(char => !isControl(char)).join("").slice(0, 255) : "",
    createdAt: typeof row.created_at === "string" && Number.isFinite(Date.parse(row.created_at)) ? row.created_at : null,
  };
}
function sameActor(first, second) {
  return first && second && first.userId === second.userId && first.therapistId === second.therapistId && first.role === second.role;
}

// Exact reviewed patient_media table and projection. Private server client only.
export function createMediaCatalog(client) {
  const projection = "id,patient_id,file_path,media_type,original_name,created_at";
  return {
    async list(patientId, offset, limit) {
      const { data, error } = await client.from("patient_media").select(projection)
        .eq("patient_id", patientId).order("created_at", { ascending: false })
        .order("id", { ascending: false }).range(offset, offset + limit);
      if (error || !Array.isArray(data)) throw new Error("Catalog unavailable");
      return data;
    },
    async find(patientId, mediaId) {
      const { data, error } = await client.from("patient_media").select(projection)
        .eq("patient_id", patientId).eq("id", mediaId).maybeSingle();
      if (error) throw new Error("Catalog unavailable");
      return data;
    },
  };
}

// readRange must use a fixed private bucket, verified MIME/size and a bounded
// byte read. Never follow a caller URL. No storage adapter is deployed here.
export function createMediaReadService({
  authorize, catalog, privateStorage, historicalReadPolicy, enabled = false,
} = {}) {
  const ready = enabled === true && historicalReadPolicy === "current-consent-required" &&
    typeof authorize === "function" && typeof catalog?.list === "function" &&
    typeof catalog?.find === "function" && typeof privateStorage?.readRange === "function";
  async function actorFor(authorization, patientId, operation) {
    const result = await authorize({ authorization, patientId, operation, requireCurrentConsent: true });
    const actor = result?.actor;
    return result?.ok === true && result.patientId === patientId && typeof actor?.userId === "string" && actor.userId &&
      typeof actor.therapistId === "string" && /^\d{9}$/.test(actor.therapistId) &&
      ["therapist", "admin"].includes(actor.role) ? actor : null;
  }
  return {
    async list({ authorization, patientId, offset = 0, limit = 50, signal } = {}) {
      if (!ready) return deny(503);
      if (typeof patientId !== "string" || !idPattern.test(patientId) ||
          !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000 ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return deny(400);
      if (signal?.aborted) return deny(409);
      try {
        const actor = await actorFor(authorization, patientId, "list");
        if (signal?.aborted) return deny(409);
        if (!actor) return deny(403);
        const rows = await catalog.list(patientId, offset, limit);
        if (signal?.aborted) return deny(409);
        if (!Array.isArray(rows) || rows.length > limit + 1) return deny(503);
        const safe = rows.map(row => safeRow(row, patientId));
        if (safe.some(row => !row) || new Set(safe.map(row => row.id)).size !== safe.length) return deny(403);
        if (!sameActor(actor, await actorFor(authorization, patientId, "list"))) return deny(403);
        if (signal?.aborted) return deny(409);
        return json(200, {
          media: safe.slice(0, limit).map(({ id, mediaType, originalName, createdAt }) => ({ id, mediaType, originalName, createdAt })),
          nextOffset: safe.length > limit ? offset + limit : null,
        });
      } catch { return deny(signal?.aborted ? 409 : 503); }
    },
    async play({ authorization, patientId, mediaId, start = 0, end = maxRange - 1, signal } = {}) {
      if (!ready) return deny(503);
      const id = normalizedId(mediaId);
      if (typeof patientId !== "string" || !idPattern.test(patientId) || !id ||
          !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          start < 0 || end < start || end - start >= maxRange) return deny(400);
      if (signal?.aborted) return deny(409);
      try {
        const actor = await actorFor(authorization, patientId, "play");
        if (signal?.aborted) return deny(409);
        if (!actor) return deny(403);
        const row = safeRow(await catalog.find(patientId, id), patientId, id);
        if (signal?.aborted) return deny(409);
        if (!row) return deny(403);
        if (!sameActor(actor, await actorFor(authorization, patientId, "play"))) return deny(403);
        if (signal?.aborted) return deny(409);
        const result = await privateStorage.readRange({ path: row.path, start, end, ...(signal ? { signal } : {}) });
        if (signal?.aborted) return deny(409);
        const size = result?.totalSize, bytes = result?.bytes, contentType = result?.contentType;
        if (!Number.isSafeInteger(size) || size <= 0 ||
            typeof contentType !== "string" || !mimeTypes[row.mediaType].has(contentType) ||
            !(bytes instanceof Uint8Array)) return deny(503);
        if (!sameActor(actor, await actorFor(authorization, patientId, "play"))) return deny(403);
        if (signal?.aborted) return deny(409);
        if (start >= size) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": "bytes */" + size } });
        const last = Math.min(end, size - 1);
        if (bytes.byteLength !== last - start + 1 || bytes.byteLength > maxRange) return deny(503);
        return new Response(bytes, { status: 206, headers: {
          ...headers, "Content-Type": contentType, "Content-Length": String(bytes.byteLength),
          "Content-Range": "bytes " + start + "-" + last + "/" + size,
          "Accept-Ranges": "bytes", "Content-Disposition": "inline",
        } });
      } catch { return deny(signal?.aborted ? 409 : 503); }
    },
  };
}
