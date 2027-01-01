import assert from "node:assert/strict";
import { test } from "node:test";
import { createMediaAuthorizer } from "./mediaAuthorization.js";
import { createMediaCatalog, createMediaReadService } from "./mediaRead.js";

const patientId = "synthetic-patient", otherPatient = "synthetic-other";
const actorA = "100000001", actorB = "100000002";
const authorization = "Bearer synthetic.account.signature";
const row = { id: 17, patient_id: patientId, file_path: patientId + "/fixture.webm",
  media_type: "video", original_name: "Synthetic video", created_at: "2026-01-01T00:00:00Z" };
const request = { authorization, patientId, mediaId: "17", start: 1, end: 3 };

function fixture(overrides = {}) {
  const state = { active: true, consent: true, owner: actorA, shared: [], role: "therapist", row: { ...row }, reads: 0, lists: 0, finds: 0, auths: 0 };
  const client = () => ({
    auth: { getUser: async token => {
      state.auths++;
      return { data: { user: token === authorization.slice(7) ? {
        id: "synthetic-user", email_confirmed_at: "2026-01-01", is_anonymous: false,
        app_metadata: { medicalcare_therapist_id: actorA, medicalcare_role: state.role, medicalcare_active: state.active },
      } : null } };
    } },
    from(table) {
      return { select() { return this; }, eq() { return this; }, async maybeSingle() {
        return { data: table === "profiles" ? { national_id: actorA, active: state.active, role: state.role }
          : { id_number: patientId, therapist_id: state.owner, allowed_therapists: state.shared,
            video_consent: state.consent, video_consent_date: "2026-01-01T00:00:00Z" } };
      } };
    },
  });
  const authorize = createMediaAuthorizer({ createClient: client, authUrl: "https://izuowmxsmpaxodookqib.supabase.co",
    publishableKey: "sb_publishable_fixture", reviewedRls: true });
  const catalog = {
    async list() { state.lists++; return [state.row]; },
    async find() { state.finds++; return state.row; },
  };
  const privateStorage = { async readRange({ path, start, end }) {
    state.reads++;
    assert.equal(path, row.file_path);
    return { bytes: new Uint8Array([1,2,3,4,5]).slice(start, end + 1), totalSize: 5, contentType: "video/webm" };
  } };
  const config = { authorize, catalog, privateStorage, enabled: true, historicalReadPolicy: "current-consent-required" };
  return { state, authorize, catalog, privateStorage, service: createMediaReadService({ ...config, ...overrides }), config };
}

test("media lists are scoped and never return storage paths or signed URLs", async () => {
  const f = fixture();
  const r = await f.service.list({ authorization, patientId });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  const result = await r.json();
  assert.deepEqual(result, { media: [{ id: "17", mediaType: "video", originalName: "Synthetic video", createdAt: row.created_at }], nextOffset: null });
  assert.equal(f.state.reads, 0);
  assert.equal(f.state.auths, 2);
});

test("protected byte range preserves media playback data without storage URLs", async () => {
  const f = fixture();
  const response = await f.service.play({ ...request, filePath: "forged", actor: "admin" });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Content-Range"), "bytes 1-3/5");
  assert.equal(response.headers.get("Content-Type"), "video/webm");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Location"), null);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [2,3,4]);
  assert.equal(f.state.reads, 1);
  assert.equal(f.state.auths, 3);
  const tail = await f.service.play({ ...request, start: 4, end: 8 });
  assert.equal(tail.headers.get("Content-Range"), "bytes 4-4/5");
  const outside = await f.service.play({ ...request, start: 8, end: 10 });
  assert.equal(outside.status, 416);
  assert.equal(outside.headers.get("Content-Range"), "bytes */5");
});

test("unrelated, anonymous, inactive and directory-only actors cannot touch the catalog", async () => {
  for (const change of [{ owner: actorB }, { active: false }, { role: "system_admin" }, { consent: false }]) {
    const f = fixture(); Object.assign(f.state, change);
    assert.equal((await f.service.list({ authorization, patientId })).status, 403);
    assert.equal((await f.service.play(request)).status, 403);
    assert.equal(f.state.lists + f.state.finds + f.state.reads, 0);
  }
  const f = fixture();
  assert.equal((await f.service.play({ ...request, authorization: undefined })).status, 403);
  assert.equal(f.state.finds, 0);
  f.state.owner = actorB;
  f.state.shared = [actorA];
  assert.equal((await f.service.play(request)).status, 206);
  f.state.shared = [];
  f.state.role = "admin";
  assert.equal((await f.service.play(request)).status, 206);
});

test("cross-patient rows, forged record IDs and unsafe legacy paths never reach storage", async () => {
  for (const fields of [{ patient_id: otherPatient }, { id: 18 }, { file_path: otherPatient + "/fixture.webm" },
    { file_path: patientId + "/../fixture.webm" }, { file_path: patientId + "/%2e%2e" },
    { file_path: patientId + "/fixture.webm?secret" }]) {
    const f = fixture(); Object.assign(f.state.row, fields);
    assert.equal((await f.service.play(request)).status, 403);
    assert.equal(f.state.reads, 0);
  }
  const f = fixture();
  assert.equal((await f.service.play({ ...request, mediaId: "../private" })).status, 400);
  assert.equal((await f.service.play({ ...request, end: 8 * 1024 * 1024 })).status, 400);
  assert.equal(f.state.auths, 0);
});

test("consent or share removal during lookup or byte read prevents release", async () => {
  const f = fixture();
  f.state.owner = actorB; f.state.shared = [actorA];
  const original = f.catalog.find;
  f.catalog.find = async (...args) => { const value = await original(...args); f.state.shared = []; return value; };
  assert.equal((await f.service.play(request)).status, 403);
  assert.equal(f.state.reads, 0);
  const g = fixture();
  const read = g.privateStorage.readRange;
  g.privateStorage.readRange = async args => { const bytes = await read(args); g.state.consent = false; return bytes; };
  const denied = await g.service.play(request);
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "MEDIA_UNAVAILABLE" });
  assert.equal(g.state.reads, 1);
  const h = fixture();
  h.catalog.list = async () => { h.state.active = false; return [row]; };
  assert.equal((await h.service.list({ authorization, patientId })).status, 403);
});

test("disabled policy, unsupported content, wrong byte length and storage errors fail closed", async () => {
  const f = fixture({ historicalReadPolicy: undefined });
  assert.equal((await f.service.play(request)).status, 503);
  assert.equal(f.state.auths, 0);
  for (const result of [{ bytes: new Uint8Array(3), totalSize: 5, contentType: "text/html" },
    { bytes: new Uint8Array(1), totalSize: 5, contentType: "video/webm" }]) {
    const g = fixture({ privateStorage: { readRange: async () => result } });
    assert.equal((await g.service.play(request)).status, 503);
  }
  const g = fixture({ privateStorage: { readRange: async () => { throw new Error("synthetic-private-storage-path"); } } });
  const response = await g.service.play(request);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "MEDIA_UNAVAILABLE" });
});

test("catalog adapter queries by patient and record id, and uses bounded deterministic pages", async () => {
  const calls = [];
  const client = { from(table) {
    calls.push(["from", table]);
    return {
      select(value) { calls.push(["select", value]); return this; },
      eq(key, value) { calls.push(["eq", key, value]); return this; },
      order(key) { calls.push(["order", key]); return this; },
      async range(start, end) { calls.push(["range", start, end]); return { data: [row] }; },
      async maybeSingle() { return { data: row }; },
    };
  } };
  const adapter = createMediaCatalog(client);
  assert.deepEqual(await adapter.list(patientId, 10, 20), [row]);
  assert.deepEqual(await adapter.find(patientId, "17"), row);
  assert.deepEqual(calls.filter(x => x[0] === "eq"), [["eq","patient_id",patientId],["eq","patient_id",patientId],["eq","id","17"]]);
  assert.deepEqual(calls.find(x => x[0] === "range"), ["range",10,30]);
});

test("read policy is explicit; prior capture and upload consent rules remain unchanged", async () => {
  const f = fixture(); f.state.consent = false;
  for (const operation of ["capture", "upload"]) assert.equal((await f.authorize({ authorization, patientId, operation })).ok, false);
  assert.equal((await f.authorize({ authorization, patientId, operation: "play" })).ok, true);
  assert.equal((await f.authorize({ authorization, patientId, operation: "play", requireCurrentConsent: true })).ok, false);
});


test("cancelled list and playback never disclose late metadata or bytes", async () => {
  const early = fixture(), pre = new AbortController();
  pre.abort();
  assert.equal((await early.service.play({ ...request, signal: pre.signal })).status, 409);
  assert.equal((await early.service.list({ authorization, patientId, signal: pre.signal })).status, 409);
  assert.equal(early.state.auths + early.state.finds + early.state.reads + early.state.lists, 0);
  const f = fixture(), listing = new AbortController();
  f.catalog.list = async () => { listing.abort(); return [row]; };
  const list = await f.service.list({ authorization, patientId, signal: listing.signal });
  assert.equal(list.status, 409);
  assert.deepEqual(await list.json(), { error: "MEDIA_UNAVAILABLE" });
  const g = fixture(), playing = new AbortController(), storageRead = g.privateStorage.readRange;
  g.privateStorage.readRange = async args => {
    assert.equal(args.signal, playing.signal);
    const result = await storageRead(args);
    playing.abort();
    return result;
  };
  const play = await g.service.play({ ...request, signal: playing.signal });
  assert.equal(play.status, 409);
  assert.equal(play.headers.get("Content-Range"), null);
  assert.deepEqual(await play.json(), { error: "MEDIA_UNAVAILABLE" });
});

test("cancelled playback stops before storage when the catalog returns late", async () => {
  const f = fixture(), controller = new AbortController();
  f.catalog.find = async () => { controller.abort(); return row; };
  assert.equal((await f.service.play({ ...request, signal: controller.signal })).status, 409);
  assert.equal(f.state.reads, 0);
});
