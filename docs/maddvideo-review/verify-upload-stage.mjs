import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { createRequire } from "node:module";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createUploadStageStore, createStagedMediaCatalog } from "./uploadStageStore.js";
import { createMediaUploadService } from "./mediaUpload.js";
import { createMediaReadService } from "./mediaRead.js";

const require = createRequire(new URL("../rls-review/package.json", import.meta.url));
const { PGlite } = require("@electric-sql/pglite");
const schema = await readFile(new URL("./upload-stage-store.sql", import.meta.url), "utf8");
const userId = "00000000-0000-4000-8000-000000000001";
const patientId = "synthetic-patient";
const authorization = "Bearer synthetic.account.signature";
const digest = "a".repeat(64), fingerprint = "b".repeat(64);
let db, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "synthetic-media-stage-"));
  db = new PGlite(dir);
  await assert.rejects(db.exec(schema), /Synthetic review database required/);
  await db.exec("SET medicalcare.review_synthetic='1'");
  await db.exec(schema);
});
after(async () => {
  await db?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
const reservation = (overrides = {}) => {
  const uploadId = randomUUID();
  return { userId, patientId, operationId: randomUUID(), uploadId, path: patientId + "/" + uploadId + ".webm",
    digest, fingerprint, contentType: "video/webm", mediaType: "video", originalName: "Synthetic recording", size: 8, ...overrides };
};
const retry = r => {
  const uploadId = randomUUID();
  return { ...r, uploadId, path: r.patientId + "/" + uploadId + ".webm" };
};

test("unique reservation across adapters, pending hidden, exact publish binding", async () => {
  const row = reservation(), a = createUploadStageStore(db), b = createUploadStageStore(db);
  const second = retry(row);
  const outcomes = await Promise.all([a.reserve(row), b.reserve(second)]);
  assert.equal(outcomes.filter(x => x.state === "new").length, 1);
  assert.equal(outcomes.filter(x => x.state === "pending").length, 1);
  const winner = outcomes[0].state === "new" ? row : second;
  const catalog = createStagedMediaCatalog(db);
  assert.equal(await catalog.find(patientId, winner.uploadId), null);
  assert.equal((await b.publish({ ...winner, userId: randomUUID() })).state, "conflict");
  assert.equal((await b.publish({ ...winner, path: "synthetic-other/forged.webm" })).state, "conflict");
  assert.equal((await b.publish({ ...winner, digest: "c".repeat(64) })).state, "conflict");
  assert.equal(await catalog.find(patientId, winner.uploadId), null);
  assert.deepEqual(await a.publish(winner), { state: "published", mediaId: winner.uploadId });
  assert.equal((await b.publish(winner)).state, "conflict");
  assert.deepEqual(await b.reserve(retry(winner)), { state: "published", mediaId: winner.uploadId });
  assert.equal((await b.reserve({ ...retry(winner), fingerprint: "c".repeat(64) })).state, "conflict");
  assert.equal((await b.reserve({ ...retry(winner), digest: "c".repeat(64) })).state, "conflict");
  assert.equal(await catalog.find("synthetic-other", winner.uploadId), null);
  const visible = await catalog.find(patientId, winner.uploadId);
  assert.equal(visible.id, winner.uploadId);
  assert.equal(visible.file_path, winner.path);
});

test("same operation identifier may be reused by different verified patient or actor without sharing rows", async () => {
  const store = createUploadStageStore(db);
  const row = reservation();
  assert.equal((await store.reserve(row)).state, "new");
  const otherActor = retry({ ...row, userId: randomUUID() });
  assert.equal((await store.reserve(otherActor)).state, "new");
  const otherPatient = retry({ ...row, patientId: "synthetic-other" });
  assert.equal((await store.reserve(otherPatient)).state, "new");
  assert.equal((await store.publish({ ...row, userId: otherActor.userId })).state, "conflict");
});

test("database rejects invalid object paths and unprivileged direct access", async () => {
  const store = createUploadStageStore(db);
  for (const override of [{ path: "synthetic-other/unsafe.webm" }, { contentType: "text/html" }, { size: 33554433 }]) {
    await assert.rejects(store.reserve(reservation(override)), /check constraint/);
  }
  await db.exec("CREATE ROLE synthetic_browser; SET ROLE synthetic_browser");
  try {
    await assert.rejects(db.query("SELECT * FROM mc_media_stage_private.uploads"), /permission denied/);
    await assert.rejects(db.query("SELECT * FROM mc_media_stage_private.published_media"), /permission denied/);
  } finally { await db.exec("RESET ROLE"); }
});

test("actual upload and read candidates compose with persistent SQL; revoked upload remains invisible", async () => {
  const objects = new Map();
  let allowed = true, revokeDuringPut = false, writes = 0;
  const authorize = async ({ authorization: header, patientId: id }) => allowed && header === authorization && id === patientId
    ? { ok: true, patientId: id, actor: { userId, therapistId: "100000001", role: "therapist" } } : { ok: false };
  const payload = new Uint8Array([26,69,223,163,1,2,3,4]);
  const operationId = randomUUID();
  const makeInput = (op = operationId) => ({
    authorization, patientId, operationId: op, contentType: "video/webm", mediaType: "video",
    originalName: "Synthetic recording", body: new ReadableStream({ start(c) { c.enqueue(payload); c.close(); } }),
  });
  const staging = createUploadStageStore(db);
  const upload = createMediaUploadService({ authorize, staging, enabled: true, inspect: async () => true,
    privateStorage: { async putNew({ path, bytes, digest: expected, ifAbsent }) {
      assert.equal(ifAbsent, true);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), expected);
      if (objects.has(path)) return false;
      writes++; objects.set(path, bytes.slice());
      if (revokeDuringPut) allowed = false;
      return true;
    } },
  });
  const uploaded = await upload(makeInput());
  assert.equal(uploaded.ok, true);
  assert.deepEqual(await upload(makeInput()), uploaded);
  assert.equal(writes, 1);
  const catalog = createStagedMediaCatalog(db);
  const read = createMediaReadService({ authorize, catalog, enabled: true, historicalReadPolicy: "current-consent-required",
    privateStorage: { async readRange({ path,start,end }) {
      const data = objects.get(path);
      return { bytes: data.slice(start,end+1), totalSize: data.length, contentType: "video/webm" };
    } },
  });
  const range = await read.play({ authorization, patientId, mediaId: uploaded.mediaId, start: 0, end: 7 });
  assert.equal(range.status, 206);
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), payload);
  revokeDuringPut = true;
  const interrupted = randomUUID();
  assert.equal((await upload(makeInput(interrupted))).status, 403);
  allowed = true;
  assert.equal((await upload(makeInput(interrupted))).status, 409);
  const pending = await db.query("SELECT upload_id AS id FROM mc_media_stage_private.uploads WHERE operation_id=$1", [interrupted]);
  assert.equal(pending.rows.length, 1);
  assert.equal(await catalog.find(patientId,pending.rows[0].id), null);
  assert.equal((await read.play({ authorization,patientId,mediaId:pending.rows[0].id })).status,403);
  assert.equal(objects.size, 2);
});

test("reservation and published retry survive database close and reopen", async () => {
  const store = createUploadStageStore(db), pending = reservation(), published = reservation();
  await store.reserve(pending);
  await store.reserve(published);
  assert.equal((await store.publish(published)).state, "published");
  await db.close();
  db = new PGlite(dir);
  const restored = createUploadStageStore(db);
  assert.equal((await restored.reserve(retry(pending))).state, "pending");
  assert.deepEqual(await restored.reserve(retry(published)), { state: "published", mediaId: published.uploadId });
  assert.equal(await createStagedMediaCatalog(db).find(patientId,pending.uploadId), null);
  assert.ok(await createStagedMediaCatalog(db).find(patientId,published.uploadId));
});
