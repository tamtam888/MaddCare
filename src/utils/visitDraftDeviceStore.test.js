import { describe, expect, it } from "vitest";
import { createVisitDraftDeviceStore } from "./visitDraftDeviceStore.js";

const scope = { accountKey: "synthetic-account", patientKey: "synthetic-patient" };
const draft = { source: "Synthetic note", audioId: null, entryId: "fixture-entry", reviewDraft: null };
const password = "synthetic-passphrase-long";
const memoryStorage = () => {
  const records = new Map();
  return { records, read: async key => records.get(key), replace: async (key, rev, next, current) => {
    if (!current() || (records.get(key)?.revision ?? null) !== rev) return false;
    records.set(key, next);
    return true;
  } };
};

describe("encrypted device checkpoints", () => {
  it("recovers with a new editor after closing and contains no cleartext scope or note", async () => {
    const db = memoryStorage();
    const first = createVisitDraftDeviceStore(scope, () => true, db);
    const revision = await first.save(draft, password);
    const serialized = JSON.stringify([...db.records]);
    for (const value of [scope.accountKey, scope.patientKey, draft.source, draft.entryId, password]) {
      expect(serialized).not.toContain(value);
    }
    const reopened = createVisitDraftDeviceStore(scope, () => true, db);
    expect(await reopened.restore(password)).toEqual({ draft, revision });
    await expect(reopened.restore("wrong-password-12345")).rejects.toThrow();
    expect(await reopened.remove(revision)).toBe(true);
    expect(await reopened.restore(password)).toBeNull();
  });
  it("separates accounts and patient records", async () => {
    const db = memoryStorage();
    await createVisitDraftDeviceStore(scope, () => true, db).save(draft, password);
    for (const other of [{ ...scope, accountKey: "other" }, { ...scope, patientKey: "other" }]) {
      const store = createVisitDraftDeviceStore(other, () => true, db);
      expect(await store.restore(password)).toBeNull();
      expect(await store.remove()).toBe(false);
    }
  });
  it("cannot overwrite or remove a newer checkpoint from a stale editor", async () => {
    const db = memoryStorage();
    const a = createVisitDraftDeviceStore(scope, () => true, db);
    const b = createVisitDraftDeviceStore(scope, () => true, db);
    const first = await a.save(draft, password);
    await expect(b.save(draft, password)).rejects.toThrow("changed");
    const second = await b.save({ ...draft, source: "New synthetic note" }, password, first);
    await expect(a.save(draft, password, first)).rejects.toThrow("changed");
    await expect(a.remove(first)).rejects.toThrow("changed");
    expect((await b.restore(password)).revision).toBe(second);
  });
  it("does not expose a draft after the account or editor changes during a read", async () => {
    const db = memoryStorage();
    let active = true;
    const store = createVisitDraftDeviceStore(scope, () => active, db);
    await store.save(draft, password);
    const read = db.read;
    db.read = async key => { const value = await read(key); active = false; return value; };
    await expect(store.restore(password)).rejects.toThrow("access changed");
    await expect(store.save(draft, password)).rejects.toThrow("access changed");
  });
  it("propagates failed storage writes instead of reporting a saved draft", async () => {
    const db = memoryStorage();
    db.replace = async () => { throw new Error("Synthetic quota failure"); };
    const store = createVisitDraftDeviceStore(scope, () => true, db);
    await expect(store.save(draft, password)).rejects.toThrow("quota");
    expect(db.records.size).toBe(0);
  });
});

it("requires actual audio for new checkpoints and recovers it after reopening", async () => {
  const db = memoryStorage();
  const first = createVisitDraftDeviceStore(scope, () => true, db);
  const audioDraft = { ...draft, audioId: "fixture-audio" };
  await expect(first.save(audioDraft, password)).rejects.toThrow("audio unavailable");
  expect(db.records.size).toBe(0);
  const audioBlob = new Blob(["synthetic audio checkpoint"], { type: "audio/wav" });
  const revision = await first.save({ ...audioDraft, audioBlob }, password);
  const restored = await createVisitDraftDeviceStore(scope, () => true, db).restore(password);
  expect(restored.revision).toBe(revision);
  expect(restored.draft.audioId).toBe(audioDraft.audioId);
  expect(await restored.draft.audioBlob.text()).toBe("synthetic audio checkpoint");
  expect(JSON.stringify([...db.records])).not.toContain("synthetic audio checkpoint");
});
