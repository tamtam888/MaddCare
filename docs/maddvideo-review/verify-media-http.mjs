import assert from "node:assert/strict";
import { test } from "node:test";
import { createMediaHttp } from "./mediaHttp.js";
import { createMediaReadService } from "./mediaRead.js";
import { createMediaUploadService } from "./mediaUpload.js";

const mediaOrigin = "https://video.example.invalid", apiOrigin = "https://api.example.invalid";
const authorization = "Bearer synthetic.account.signature", patientId = "synthetic-patient";
const operationId = "00000000-0000-4000-8000-000000000001";
const actor = { userId: "synthetic-user", therapistId: "100000001", role: "therapist" };
const bytes = new Uint8Array([26,69,223,163,1,2,3,4]);
function fixture(overrides = {}) {
  const state = { admitted: 0, auths: 0, reads: 0, inspected: 0, consent: true, row: null, object: null, reserved: null };
  const authorize = async input => {
    state.auths++;
    return input.authorization === authorization && input.patientId === patientId && state.consent
      ? { ok: true, patientId, actor } : { ok: false };
  };
  const readService = createMediaReadService({ authorize, enabled: true, historicalReadPolicy: "current-consent-required",
    catalog: { list: async () => state.row ? [state.row] : [], find: async () => state.row },
    privateStorage: { readRange: async ({ start, end }) => { state.reads++; return { bytes: state.object.slice(start, end + 1), totalSize: state.object.length, contentType: "video/webm" }; } },
  });
  const uploadService = createMediaUploadService({ authorize, enabled: true, maxBytes: 32,
    staging: { reserve: async row => { state.reserved = row; return { state: "new", uploadId: row.uploadId }; },
      publish: async () => { state.row = { id: "synthetic-media", patient_id: patientId, file_path: state.reserved.path,
        media_type: "video", original_name: state.reserved.originalName, created_at: "2026-01-01T00:00:00Z" }; return { state: "published", mediaId: state.row.id }; } },
    privateStorage: { putNew: async ({ bytes: value }) => { state.object = value; return true; } },
    inspect: async () => { state.inspected++; return true; },
  });
  const config = { apiOrigin, mediaOrigin, readService, uploadService, enabled: true, maxBytes: 32,
    admit: async ({ clientKey }) => { assert.equal(clientKey, "trusted-gateway"); state.admitted++; return true; } };
  const handle = createMediaHttp({ ...config, ...overrides });
  function call(operation, { origin = mediaOrigin, method = "POST", body, headers = {}, url = apiOrigin + "/api/media/" + operation,
    clientKey = "trusted-gateway", signal } = {}) {
    const isUpload = operation === "upload";
    const defaults = isUpload ? { "Content-Type": "video/webm", "X-MedicalCare-Patient": patientId, "X-Media-Operation": operationId,
      "X-Media-Type": "video", "X-Media-Name": encodeURIComponent("Synthetic recording") } : { "Content-Type": "application/json" };
    return handle(new Request(url, { method, headers: { Origin: origin, Authorization: authorization, ...defaults, ...headers },
      ...(method === "POST" ? { body: body ?? (isUpload ? bytes : JSON.stringify({ patientId })), duplex: "half" } : {}), signal }), { clientKey });
  }
  return { state, config, call };
}
test("synthetic upload, list and authenticated playback compose without storage URLs", async () => {
  const f = fixture();
  const upload = await f.call("upload"); assert.equal(upload.status, 200);
  assert.deepEqual(await upload.json(), { mediaId: "synthetic-media" });
  const list = await f.call("list"); assert.equal(list.status, 200);
  const value = await list.json(); assert.equal(value.media[0].originalName, "Synthetic recording");
  assert.doesNotMatch(JSON.stringify(value), /file_path|https?:\/\//);
  const play = await f.call("play", { body: JSON.stringify({ patientId, mediaId: "synthetic-media", start: 1, end: 3 }) });
  assert.equal(play.status, 206); assert.equal(play.headers.get("Content-Range"), "bytes 1-3/8");
  assert.equal(play.headers.get("Cache-Control"), "no-store"); assert.equal(play.headers.get("Location"), null);
  assert.deepEqual([...new Uint8Array(await play.arrayBuffer())], [69,223,163]);
  f.state.consent = false;
  assert.equal((await f.call("list")).status, 403);
  assert.equal((await f.call("play", { body: JSON.stringify({ patientId, mediaId: "synthetic-media" }) })).status, 403);
  assert.equal(f.state.reads, 1);
});
test("reject wrong origins, query identifiers, unsupported methods and missing trusted admission", async () => {
  const f = fixture();
  for (const [operation, args, status] of [
    ["list", { origin: "https://untrusted.example.invalid" }, 403],
    ["play", { url: apiOrigin + "/api/media/play?patient=synthetic" }, 404],
    ["list", { method: "GET" }, 405],
    ["upload", { headers: { Authorization: "invalid" } }, 401],
    ["upload", { clientKey: null, headers: { "X-Client-Key": "trusted-gateway" } }, 503],
    ["upload", { headers: { "Content-Encoding": "gzip" } }, 415],
  ]) { const response = await f.call(operation, args); assert.equal(response.status, status); assert.deepEqual(await response.json(), { error: "MEDIA_UNAVAILABLE" }); }
  assert.equal(f.state.admitted + f.state.auths, 0);
  assert.equal((await fixture({ enabled: false }).call("list")).status, 503);
  assert.equal((await fixture({ admit: undefined }).call("list")).status, 503);
  assert.equal((await fixture({ admit: async () => false }).call("list")).status, 429);
});
test("bounded inputs and strict allowlist reject forged scope or malformed data before service access", async () => {
  const f = fixture();
  for (const [operation, args, status] of [
    ["list", { body: JSON.stringify({ patientId, role: "admin" }) }, 400],
    ["play", { body: JSON.stringify({ patientId, mediaId: "synthetic-media", start: "0" }) }, 400],
    ["list", { body: "x".repeat(2050) }, 413],
    ["list", { body: "{broken" }, 400],
    ["upload", { headers: { "Content-Length": "33" } }, 413],
    ["upload", { headers: { "X-Media-Name": "%ZZ" } }, 400],
    ["upload", { headers: { "Content-Type": "text/html" } }, 400],
  ]) assert.equal((await f.call(operation, args)).status, status);
  assert.equal(f.state.auths + f.state.inspected, 0);
});
test("preflight allows only explicit route headers, never credentials or wildcard origins", async () => {
  const f = fixture();
  const headers = { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type, x-media-name" };
  const ok = await f.call("upload", { method: "OPTIONS", headers });
  assert.equal(ok.status, 204); assert.equal(ok.headers.get("Access-Control-Allow-Origin"), mediaOrigin);
  assert.equal(ok.headers.get("Access-Control-Allow-Credentials"), null);
  assert.equal((await f.call("list", { method: "OPTIONS", headers })).status, 403);
  assert.equal(f.state.admitted, 0);
});
test("deadline aborts stalled upstream calls and returns fixed errors without late data", { timeout: 2000 }, async () => {
  let signal;
  const f = fixture({ timeoutMs: 15, admit: async args => { signal = args.signal; return new Promise(() => {}); } });
  const response = await f.call("list");
  assert.equal(response.status, 504); assert.equal(signal.aborted, true);
  assert.deepEqual(await response.json(), { error: "MEDIA_UNAVAILABLE" });
  assert.equal(f.state.auths, 0);
});
test("client abort interrupts active work without returning private response", { timeout: 2000 }, async () => {
  const controller = new AbortController(); let started, observed;
  const began = new Promise(resolve => { started = resolve; });
  const f = fixture({ readService: { list: async args => { observed = args.signal; started(); return new Promise(() => {}); }, play: async () => {} } });
  const pending = f.call("list", { signal: controller.signal }); await began; controller.abort();
  const response = await pending; assert.equal(response.status, 409); assert.equal(observed.aborted, true);
  assert.deepEqual(await response.json(), { error: "MEDIA_UNAVAILABLE" });
});
