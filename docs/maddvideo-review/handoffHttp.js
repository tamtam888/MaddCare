// REVIEW ONLY. Fetch Request/Response boundary, not mounted in either app.
const paths = { "/api/handoff/issue": "issue", "/api/handoff/redeem": "redeem" };
const fields = { issue: ["patientId", "mode", "lang"], redeem: ["code"] };
const maxBytes = 2048;
const bearer = /^Bearer [A-Za-z0-9_.-]{20,8192}$/;
const origins = value => {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && value === u.origin ? u.origin : null;
  } catch { return null; }
};
const json = (status, body, origin, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "Content-Type": "application/json", "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    Vary: "Origin", ...(origin ? { "Access-Control-Allow-Origin": origin } : {}), ...extra,
  },
});
const reject = (status, origin, extra) => json(status, { error: "HANDOFF_UNAVAILABLE" }, origin, extra);

async function readBody(request) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("Content-Type") ?? "") ||
      !["", "identity"].includes(request.headers.get("Content-Encoding") ?? "")) return { status: 415 };
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return { status: 413 };
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 };
  let total = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { status: 413 };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { body: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch { return { status: 400 }; }
  finally { reader.releaseLock(); }
}

// admit must be a deployment-supplied shared abuse control. clientKey must
// come from trusted gateway context, never a caller-supplied header or body.
// Require it before reading clinical data; never pass tokens or patient IDs.
export function createHandoffHttp({
  service, apiOrigin, medicalOrigin, mediaOrigin, admit, enabled = false,
} = {}) {
  const api = origins(apiOrigin), medical = origins(medicalOrigin), media = origins(mediaOrigin);
  const ready = enabled === true && api && medical && media && medical !== media &&
    typeof service?.issue === "function" && typeof service?.redeem === "function" && typeof admit === "function";
  return async function handle(request, { clientKey } = {}) {
    try {
      if (!ready) return reject(503);
      const url = new URL(request.url);
      const operation = Object.hasOwn(paths, url.pathname) ? paths[url.pathname] : null;
      if (url.origin !== api || url.search || url.hash || !operation) return reject(404);
      const origin = operation === "issue" ? medical : media;
      if (request.headers.get("Origin") !== origin) return reject(403);
      if (request.method === "OPTIONS") {
        const asked = (request.headers.get("Access-Control-Request-Headers") ?? "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
        if (request.headers.get("Access-Control-Request-Method") !== "POST" ||
            !asked.every(name => ["authorization", "content-type"].includes(name))) return reject(403, origin);
        return new Response(null, { status: 204, headers: {
          "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
          Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
        } });
      }
      if (request.method !== "POST") return reject(405, origin, { Allow: "POST, OPTIONS" });
      const authorization = request.headers.get("Authorization") ?? "";
      if (!bearer.test(authorization)) return reject(401, origin);
      if (typeof clientKey !== "string" || !clientKey || clientKey.length > 256) return reject(503, origin);
      const admitted = await admit({ operation, clientKey });
      if (admitted !== true) return reject(admitted === false ? 429 : 503, origin);
      const decoded = await readBody(request);
      if (decoded.status) return reject(decoded.status, origin);
      const body = decoded.body;
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).length !== fields[operation].length ||
          !fields[operation].every(key => Object.hasOwn(body, key) && typeof body[key] === "string")) return reject(400, origin);
      const result = await service[operation]({ authorization, ...body });
      if (result?.ok !== true) return reject([400, 401, 403].includes(result?.status) ? result.status : 503, origin);
      return json(200, operation === "issue"
        ? { url: result.url, expiresAt: result.expiresAt }
        : { patientId: result.patientId, mode: result.mode, lang: result.lang }, origin);
    } catch {
      // Never echo or log request bodies, credentials, codes, or exceptions.
      return reject(503);
    }
  };
}
