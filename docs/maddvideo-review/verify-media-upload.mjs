import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { createMediaAuthorizer } from "./mediaAuthorization.js";
import { createMediaUploadService } from "./mediaUpload.js";

const patientId = "synthetic-patient", A = "100000001", B = "100000002";
const authorization = "Bearer synthetic.account.signature";
const operationId = "00000000-0000-4000-8000-000000000001";
const bytes = new Uint8Array([26,69,223,163,1,2,3,4]);
function stream(data = bytes) {
  return new ReadableStream({ start(controller) { controller.enqueue(data); controller.close(); } });
}
const input = (overrides = {}) => ({ authorization, patientId, operationId, contentType: "video/webm",
  mediaType: "video", originalName: "../Synthetic recording.webm", body: stream(), ...overrides });

function fixture(overrides = {}) {
  const state = { owner: A, shared: [], role: "therapist", active: true, consent: true, inspected: 0, puts: 0, published: 0, auths: 0 };
  const createClient = () => ({
    auth: { getUser: async token => {
      state.auths++;
      return { data: { user: token === authorization.slice(7) ? {
        id: "synthetic-user", is_anonymous: false, email_confirmed_at: "2026-01-01",
        app_metadata: { medicalcare_therapist_id: A, medicalcare_role: state.role, medicalcare_active: state.active },
      } : null } };
    } },
    from(table) {
      return { select() { return this; }, eq() { return this; }, async maybeSingle() {
        return { data: table === "profiles" ? { national_id: A, role: state.role, active: state.active }
          : { id_number: patientId, therapist_id: state.owner, allowed_therapists: state.shared,
            video_consent: state.consent, video_consent_date: "2026-01-01T00:00:00Z" } };
      } };
    },
  });
  const authorize = createMediaAuthorizer({ createClient, authUrl: "https://izuowmxsmpaxodookqib.supabase.co",
    publishableKey: "sb_publishable_fixture", reviewedRls: true });
  // Atomic in-memory test doubles only. Not deployment adapters.
  const pending = new Map(), objects = new Map(), visible = new Map();
  const key = x => JSON.stringify([x.userId, x.patientId, x.operationId]);
  const staging = {
    async reserve(row) {
      const old = pending.get(key(row));
      if (old) {
        if (old.fingerprint !== row.fingerprint) return { state: "conflict" };
        return old.mediaId ? { state: "published", mediaId: old.mediaId } : { state: "pending" };
      }
      pending.set(key(row), { ...row });
      return { state: "new", uploadId: row.uploadId };
    },
    async publish(row) {
      const old = pending.get(key(row));
      if (!old || old.uploadId !== row.uploadId || old.path !== row.path || old.digest !== row.digest ||
          old.fingerprint !== row.fingerprint || !objects.has(row.path) || old.mediaId) throw new Error("invalid pending");
      state.published++;
      old.mediaId = "synthetic-media-" + state.published;
      visible.set(old.mediaId, { ...old });
      return { state: "published", mediaId: old.mediaId };
    },
  };
  const privateStorage = { async putNew({ path, bytes: data, contentType, digest, ifAbsent }) {
    assert.equal(ifAbsent, true);
    assert.equal(contentType, "video/webm");
    assert.match(path, /^synthetic-patient\/[a-f0-9-]{36}\.webm$/);
    assert.equal(digest, createHash("sha256").update(data).digest("hex"));
    if (objects.has(path)) return false;
    state.puts++; objects.set(path, data.slice()); return true;
  } };
  const inspect = async () => { state.inspected++; return true; };
  const config = { authorize, staging, privateStorage, inspect, enabled: true, maxBytes: 32 };
  return { state, pending, objects, visible, staging, privateStorage, config, upload: createMediaUploadService({ ...config, ...overrides }) };
}

test("authorized upload uses server-generated path, no links, and publishes only after verified write", async () => {
  const f = fixture();
  const result = await f.upload(input({ filePath: "forged/secret", userId: "forged", role: "admin" }));
  assert.deepEqual(result, { ok: true, mediaId: "synthetic-media-1" });
  assert.equal(f.state.puts, 1);
  assert.equal(f.state.published, 1);
  assert.equal(f.visible.size, 1);
  const item = f.visible.get(result.mediaId);
  assert.equal(item.originalName, "..Synthetic recording.webm");
  assert.doesNotMatch(item.path, /Synthetic recording|forged/);
  assert.equal(f.state.auths, 5);
});

test("unauthorized, nonclinical, inactive and consent-revoked actors cannot read body", async () => {
  for (const change of [{ owner: B }, { active: false }, { role: "system_admin" }, { consent: false }]) {
    const f = fixture(); Object.assign(f.state, change);
    let reads = 0;
    const denied = await f.upload(input({ body: { getReader() { reads++; throw new Error("unexpected"); } } }));
    assert.equal(denied.status, 403);
    assert.equal(reads + f.state.puts + f.state.inspected, 0);
  }
  const f = fixture();
  assert.equal((await f.upload(input({ authorization: undefined }))).status, 403);
  f.state.owner = B; f.state.shared = [A];
  assert.equal((await f.upload(input())).ok, true);
});

test("body size, length, content signature and real-inspector gate fail closed", async () => {
  const f = fixture();
  for (const [overrides, status] of [
    [{ contentLength: 33 }, 413],
    [{ body: stream(new Uint8Array(33)) }, 413],
    [{ contentLength: 4 }, 400],
    [{ contentType: "text/html" }, 400],
    [{ mediaType: "image" }, 415],
    [{ body: stream(new Uint8Array([1,2,3,4])) }, 415],
  ]) assert.equal((await f.upload(input(overrides))).status, status);
  assert.equal(f.state.inspected, 0);
  const g = fixture({ inspect: async () => false });
  assert.equal((await g.upload(input())).status, 415);
  assert.equal(g.pending.size, 0);
  const h = fixture({ inspect: undefined });
  assert.equal((await h.upload(input())).status, 503);
  assert.equal(h.state.auths, 0);
});

test("completed retry returns same media id without rewriting; conflicting input is denied", async () => {
  const f = fixture();
  const first = await f.upload(input());
  assert.deepEqual(await f.upload(input()), first);
  assert.equal(f.state.puts, 1);
  const changed = bytes.slice(); changed[7] = 9;
  assert.equal((await f.upload(input({ body: stream(changed) }))).status, 409);
  assert.equal(f.state.published, 1);
  assert.equal(f.objects.size, 1);
});

test("concurrent upload attempts reserve once, never overwrite or duplicate publication", async () => {
  const f = fixture();
  const results = await Promise.all([f.upload(input()), f.upload(input())]);
  assert.ok(results.some(r => r.ok));
  assert.ok(results.every(r => r.ok || r.status === 409));
  assert.equal(f.state.puts, 1);
  assert.equal(f.state.published, 1);
});

test("revocation during inspection or storage prevents publication", async () => {
  const f = fixture();
  const upload = createMediaUploadService({ ...f.config, inspect: async () => { f.state.consent = false; return true; } });
  assert.equal((await upload(input())).status, 403);
  assert.equal(f.pending.size, 0);
  const g = fixture();
  const put = g.privateStorage.putNew;
  g.privateStorage.putNew = async args => { const ok = await put(args); g.state.active = false; return ok; };
  assert.equal((await g.upload(input())).status, 403);
  assert.equal(g.objects.size, 1);
  assert.equal(g.visible.size, 0);
});

test("ambiguous storage or publication outcome preserves existing bytes and prevents retries from overwriting", async () => {
  const f = fixture();
  const put = f.privateStorage.putNew;
  f.privateStorage.putNew = async args => { await put(args); throw new Error("synthetic-private-path"); };
  const failed = await f.upload(input());
  assert.deepEqual(failed, { ok: false, status: 503, error: "MEDIA_UPLOAD_UNAVAILABLE" });
  assert.equal(f.objects.size, 1);
  assert.equal(f.visible.size, 0);
  assert.equal((await f.upload(input())).status, 409);
  assert.equal(f.state.puts, 1);
  const g = fixture();
  const publish = g.staging.publish;
  g.staging.publish = async args => { await publish(args); throw new Error("synthetic response lost"); };
  assert.equal((await g.upload(input())).status, 503);
  assert.deepEqual(await g.upload(input()), { ok: true, mediaId: "synthetic-media-1" });
  assert.equal(g.state.puts, 1);
  assert.equal(g.state.published, 1);
});

test("explicit cancellation remains private and disabled candidate performs no work", async () => {
  const f = fixture();
  const controller = new AbortController();
  const put = f.privateStorage.putNew;
  f.privateStorage.putNew = async args => { const ok = await put(args); controller.abort(); return ok; };
  assert.equal((await f.upload(input({ signal: controller.signal }))).status, 409);
  assert.equal(f.visible.size, 0);
  const g = fixture({ enabled: false });
  assert.equal((await g.upload(input())).status, 503);
  assert.equal(g.state.auths, 0);
});

test("audio and image formats are recognized only with matching approved inspection", async () => {
  for (const [contentType, mediaType, data] of [
    ["audio/ogg", "audio", [79,103,103,83,1,2]],
    ["image/png", "image", [137,80,78,71,13,10,26,10,1]],
  ]) {
    const f = fixture({ privateStorage: { putNew: async () => true } });
    // The shared staging test double requires a recorded private object.
    const upload = createMediaUploadService({ ...f.config,
      privateStorage: { putNew: async ({ path, bytes }) => { f.objects.set(path, bytes); return true; } },
      inspect: async x => x.contentType === contentType && x.mediaType === mediaType,
    });
    assert.equal((await upload(input({ contentType, mediaType, body: stream(new Uint8Array(data)) }))).ok, true);
  }
});


test("aborting a stalled upload releases the pending reader without inspecting or storing bytes", { timeout: 2000 }, async () => {
  const f = fixture(), controller = new AbortController();
  let reading, cancelled = 0;
  const started = new Promise(resolve => { reading = resolve; });
  const body = new ReadableStream({
    pull() { reading(); return new Promise(() => {}); },
    cancel() { cancelled++; return new Promise(() => {}); },
  }, { highWaterMark: 0 });
  const pending = f.upload(input({ body, signal: controller.signal }));
  await started;
  controller.abort();
  assert.deepEqual(await pending, { ok: false, status: 409, error: "MEDIA_UPLOAD_UNAVAILABLE" });
  assert.equal(cancelled, 1);
  assert.equal(body.locked, false);
  assert.equal(f.state.inspected + f.state.puts + f.state.published + f.pending.size, 0);
});

test("oversized upload rejection does not wait for a stalled producer cancellation", { timeout: 2000 }, async () => {
  const f = fixture();
  const body = new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(33)); },
    cancel() { return new Promise(() => {}); },
  });
  assert.equal((await f.upload(input({ body }))).status, 413);
  assert.equal(body.locked, false);
  assert.equal(f.pending.size, 0);
});
