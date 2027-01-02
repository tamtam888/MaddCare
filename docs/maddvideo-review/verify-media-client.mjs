import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrivateMediaClient } from "./mediaClient.js";
import { createMediaHttp } from "./mediaHttp.js";
import { createMediaReadService } from "./mediaRead.js";
import { createMediaUploadService } from "./mediaUpload.js";

const apiOrigin = "https://api.example.invalid", mediaOrigin = "https://video.example.invalid";
const patientId = "synthetic-patient", operationId = "00000000-0000-4000-8000-000000000001";
const actor = { userId: "synthetic-user", therapistId: "100000001", role: "therapist" };
const accessToken = "synthetic.account.signature";
const bytes = new Uint8Array([26,69,223,163,1,2,3,4]);
const blob = new Blob([bytes], { type: "video/webm" });
function fixture(overrides = {}) {
  const state = { epoch: 1, actor, consent: true, requests: 0, row: null, object: null, reserved: null };
  const authorize = async input => input.authorization === "Bearer " + accessToken &&
    input.patientId === patientId && state.consent ? { ok: true, patientId, actor } : { ok: false };
  const readService = createMediaReadService({ authorize, enabled: true, historicalReadPolicy: "current-consent-required",
    catalog: { list: async () => state.row ? [state.row] : [], find: async () => state.row },
    privateStorage: { readRange: async ({ start, end }) => ({ bytes: state.object.slice(start, end + 1),
      totalSize: state.object.length, contentType: "video/webm" }) },
  });
  const uploadService = createMediaUploadService({ authorize, enabled: true, maxBytes: 32,
    staging: { reserve: async row => { state.reserved = row; return { state: "new", uploadId: row.uploadId }; },
      publish: async () => { state.row = { id: "synthetic-media", patient_id: patientId, file_path: state.reserved.path,
        media_type: "video", original_name: state.reserved.originalName, created_at: "2026-01-01T00:00:00Z" }; return { state: "published", mediaId: state.row.id }; } },
    privateStorage: { putNew: async ({ bytes: data }) => { state.object = data; return true; } },
    inspect: async () => true,
  });
  const handler = createMediaHttp({ apiOrigin, mediaOrigin, readService, uploadService, enabled: true,
    maxBytes: 32, admit: async () => true });
  const options = { apiOrigin, patientId, getIdentity: () => state.actor, getEpoch: () => state.epoch,
    getSession: async () => ({ data: { session: { user: { id: state.actor.userId }, access_token: accessToken, expires_at: Math.floor(Date.now()/1000) + 300 } } }),
    fetchImpl: async (url, init) => {
      state.requests++;
      assert.equal(new URL(url).origin, apiOrigin); assert.equal(new URL(url).search, "");
      assert.doesNotMatch(url, /synthetic-patient|synthetic.account/);
      assert.equal(init.redirect, "error"); assert.equal(init.credentials, "omit"); assert.equal(init.cache, "no-store");
      assert.equal(init.referrerPolicy, "no-referrer");
      return handler(new Request(url, { ...init, headers: { ...init.headers, Origin: mediaOrigin } }), { clientKey: "synthetic-gateway" });
    },
    ...overrides,
  };
  return { client: createPrivateMediaClient(options), options, state };
}
test("scoped browser client composes upload, Hebrew label, private listing and bounded read", async () => {
  const f = fixture();
  assert.deepEqual(await f.client.upload({ blob, mediaType: "video", operationId, originalName: "הקלטת דמה" }), { mediaId: "synthetic-media" });
  const listed = await f.client.list({ patientId: "forged" });
  assert.equal(listed.media[0].originalName, "הקלטת דמה");
  assert.doesNotMatch(JSON.stringify(listed), /https?:\/\/|file_path/);
  const range = await f.client.readRange({ mediaId: listed.media[0].id, mediaType: "video", start: 1, end: 3 });
  assert.deepEqual([...range.bytes], [69,223,163]); assert.equal(range.totalSize, 8);
  f.state.consent = false;
  await assert.rejects(f.client.list(), /MEDIA_RETRY_REQUIRED/);
  f.client.dispose();
  await assert.rejects(f.client.list(), /MEDIA_RETRY_REQUIRED/);
  assert.equal(f.state.requests, 4);
});
test("wrong URL, invalid scope, malformed ranges and invalid upload never retrieve a token", async () => {
  let sessions = 0;
  const f = fixture({ getSession: async () => { sessions++; throw new Error("unexpected"); } });
  for (const apiOrigin of ["http://api.example.invalid", "https://api.example.invalid/path", "https://user@api.example.invalid"]) {
    assert.throws(() => createPrivateMediaClient({ ...f.options, apiOrigin }), /MEDIA_RETRY_REQUIRED/);
  }
  await assert.rejects(f.client.readRange({ mediaId: "../private", mediaType: "video" }), /MEDIA_RETRY_REQUIRED/);
  await assert.rejects(f.client.readRange({ mediaId: "synthetic-media", mediaType: "video", end: 5 * 1024 * 1024 }), /MEDIA_RETRY_REQUIRED/);
  await assert.rejects(f.client.upload({ blob, mediaType: "image", operationId }), /MEDIA_RETRY_REQUIRED/);
  assert.equal(sessions, 0);
});
test("account change and invalid session reject before request", async () => {
  const f = fixture();
  f.state.epoch++;
  await assert.rejects(f.client.list(), /MEDIA_RETRY_REQUIRED/);
  assert.equal(f.state.requests, 0);
  const g = fixture({ getSession: async () => ({ data: { session: { user: { id: "other-user" }, access_token: accessToken, expires_at: Date.now()/1000 + 60 } } }) });
  await assert.rejects(g.client.list(), /MEDIA_RETRY_REQUIRED/);
  assert.equal(g.state.requests, 0);
});
test("malformed metadata, direct links, unexpected media and truncated byte ranges fail closed", async () => {
  const f = fixture({ fetchImpl: async () => new Response(JSON.stringify({ media: [{ id: "synthetic", mediaType: "video", originalName: "Synthetic",
    createdAt: null, signedUrl: "https://storage.example.invalid/private" }], nextOffset: null }), { headers: { "Content-Type": "application/json" } }) });
  await assert.rejects(f.client.list(), /MEDIA_RETRY_REQUIRED/);
  for (const [headers, payload] of [
    [{ "Content-Type": "text/html", "Content-Range": "bytes 0-2/8" }, [1,2,3]],
    [{ "Content-Type": "video/webm", "Content-Range": "bytes 1-3/8" }, [1,2,3]],
    [{ "Content-Type": "video/webm", "Content-Range": "bytes 0-2/8" }, [1,2]],
    [{ "Content-Type": "video/webm", "Content-Range": "bytes 0-2/8" }, [1,2,3,4]],
  ]) {
    const g = fixture({ fetchImpl: async () => new Response(new Uint8Array(payload), { status: 206, headers }) });
    await assert.rejects(g.client.readRange({ mediaId: "synthetic-media", mediaType: "video", start: 0, end: 2 }), /MEDIA_RETRY_REQUIRED/);
  }
});
test("dispose, external cancellation and timeout reject late or stalled transport", { timeout: 2000 }, async () => {
  for (const mode of ["dispose", "caller", "timeout"]) {
    let start, observed;
    const started = new Promise(resolve => { start = resolve; });
    const caller = new AbortController();
    const f = fixture({ timeoutMs: mode === "timeout" ? 15 : 1000,
      fetchImpl: async (_url, init) => { observed = init.signal; start(); return new Promise(() => {}); } });
    const pending = assert.rejects(f.client.list({ signal: caller.signal }), /MEDIA_RETRY_REQUIRED/);
    await started;
    if (mode === "dispose") f.client.dispose(); else if (mode === "caller") caller.abort();
    await pending;
    assert.equal(observed.aborted, true);
  }
});
test("account change during delayed response rejects private content", async () => {
  let resolve, started;
  const began = new Promise(done => { started = done; });
  const response = new Promise(done => { resolve = done; });
  const f = fixture({ fetchImpl: async () => { started(); return response; } });
  const pending = assert.rejects(f.client.list(), /MEDIA_RETRY_REQUIRED/); await began;
  f.state.epoch++;
  resolve(new Response(JSON.stringify({ media: [], nextOffset: null }), { headers: { "Content-Type": "application/json" } }));
  await pending;
});
