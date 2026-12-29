import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureAudioWriter, saveAudioBlob, loadAudioBlob, deleteAudioBlob } from "./audioStorage";
import { addDocument, listDocuments, getDocumentBlob, deleteDocument } from "../services/documentsStore";

const fixture = vi.hoisted(() => ({ identity: null, epoch: 0 }));
vi.mock("../lib/pilotSession.js", () => ({
  syntheticAuth: false, currentPilotIdentity: () => fixture.identity,
  isPilotLoggedIn: () => Boolean(fixture.identity), currentPilotIdentityEpoch: () => fixture.epoch,
}));
vi.mock("../medplumClient", () => ({ medplum: {} }));
const A = { userId: "synthetic-A", therapistId: "100000001", isAdmin: false };
const B = { userId: "synthetic-B", therapistId: "100000002", isAdmin: false };

// A deliberately small asynchronous IndexedDB test double. Browser spec tests
// the real IndexedDB separately; do not treat these as browser verification.
function mockIndexedDB() {
  const databases = new Map();
  const open = vi.fn(name => {
    const request = {};
    queueMicrotask(() => {
      const fresh = !databases.has(name);
      if (fresh) databases.set(name, new Map());
      const stores = databases.get(name);
      request.result = {
        objectStoreNames: { contains: key => stores.has(key) },
        createObjectStore(key) {
          stores.set(key, new Map());
          return { createIndex() {} };
        },
        close() {},
        transaction() {
          const tx = {
            objectStore(key) {
              const values = stores.get(key);
              const read = result => {
                const req = {};
                queueMicrotask(() => { req.result = result; req.onsuccess?.(); });
                return req;
              };
              return {
                put: (value, id) => values.set(id, value),
                add: value => values.set(value.id, value),
                delete: id => values.delete(id),
                get: id => read(values.get(id)),
                index: () => ({ getAll: patientKey => read([...values.values()].filter(v => v.patientKey === patientKey)) }),
              };
            },
            abort() { tx.onabort?.(); },
          };
          // Wait for request handlers before dispatching transaction completion.
          setTimeout(() => tx.oncomplete?.(), 0);
          return tx;
        },
      };
      if (fresh) request.onupgradeneeded?.({ target: request });
      request.onsuccess?.({ target: request });
    });
    return request;
  });
  return { databases, open };
}
let db;
beforeEach(() => {
  fixture.identity = A;
  fixture.epoch++;
  db = mockIndexedDB();
  vi.stubGlobal("indexedDB", db);
});
afterEach(() => vi.unstubAllGlobals());

describe("verified account media access", () => {
  it("isolates identical audio IDs, preserves A on B deletion and preserves late recording in A", async () => {
    await saveAudioBlob("same", new Blob(["A"]), "synthetic-patient");
    const writer = captureAudioWriter("synthetic-patient");
    fixture.identity = B;
    expect(await loadAudioBlob("same", "synthetic-patient")).toBeNull();
    await deleteAudioBlob("same", "synthetic-patient");
    await saveAudioBlob("same", new Blob(["B"]), "synthetic-patient");
    expect(writer.isCurrent()).toBe(false);
    await writer.save("late", new Blob(["late A"]));
    expect(await loadAudioBlob("late", "synthetic-patient")).toBeNull();
    expect(await (await loadAudioBlob("same", "synthetic-patient")).text()).toBe("B");
    fixture.identity = A;
    expect(await (await loadAudioBlob("same", "synthetic-patient")).text()).toBe("A");
    expect(await (await loadAudioBlob("late", "synthetic-patient")).text()).toBe("late A");
  });
  it("binds audio to one patient even within the same account, preserving older unlinked bytes", async () => {
    await saveAudioBlob("a", new Blob(["A"]), "patient-a");
    expect(await loadAudioBlob("a", "patient-b")).toBeNull();
    expect(await deleteAudioBlob("a", "patient-b")).toBe(false);
    await expect(saveAudioBlob("a", new Blob(["B"]), "patient-b")).rejects.toThrow("link requires review");
    await expect(loadAudioBlob("a")).rejects.toThrow("patient key required");
    expect(await (await loadAudioBlob("a", "patient-a")).text()).toBe("A");
    const scopedStore = [...db.databases.values()][0].get("audio");
    const old = new Blob(["old unlinked"]);
    scopedStore.set("old", old);
    expect(await loadAudioBlob("old","patient-a")).toBeNull();
    expect(await deleteAudioBlob("old","patient-a")).toBe(false);
    await expect(saveAudioBlob("old", new Blob(["new"]), "patient-a")).rejects.toThrow("link requires review");
    expect(scopedStore.get("old")).toBe(old);
    expect(await deleteAudioBlob("a","patient-a")).toBe(true);
    expect(await loadAudioBlob("a","patient-a")).toBeNull();
  });
  it("does not disclose or remove documents held by a different account", async () => {
    const a = await addDocument("same-patient", new File(["A"], "a.pdf", { type: "application/pdf" }));
    fixture.identity = B;
    expect(await listDocuments("same-patient")).toEqual([]);
    expect(await getDocumentBlob(a.id, "same-patient")).toBeNull();
    await deleteDocument(a.id, "same-patient");
    const b = await addDocument("same-patient", new File(["B"], "b.pdf", { type: "application/pdf" }));
    expect((await listDocuments("same-patient")).map(doc => doc.id)).toEqual([b.id]);
    fixture.identity = A;
    expect((await listDocuments("same-patient")).map(doc => doc.id)).toEqual([a.id]);
    expect(await (await getDocumentBlob(a.id, "same-patient")).text()).toBe("A");
    expect(await getDocumentBlob(b.id, "same-patient")).toBeNull();
  });
  it("blocks pending audio and document reads when identity changes", async () => {
    await saveAudioBlob("a", new Blob(["A"]), "synthetic-patient");
    const doc = await addDocument("p", new File(["A"], "a.pdf"));
    const audioRead = loadAudioBlob("a", "synthetic-patient");
    const documentRead = getDocumentBlob(doc.id, "p");
    fixture.identity = B;
    await expect(audioRead).rejects.toThrow("session changed");
    await expect(documentRead).rejects.toThrow("session changed");
  });
  it("checks document patient identity within the same account", async () => {
    const a = await addDocument("patient-a", new File(["A"], "a.pdf", {type:"application/pdf"}));
    const b = await addDocument("patient-b", new File(["B"], "b.pdf", {type:"application/pdf"}));
    expect(await getDocumentBlob(a.id, "patient-b")).toBeNull();
    expect(await deleteDocument(a.id, "patient-b")).toBe(false);
    await expect(getDocumentBlob(a.id)).rejects.toThrow("patient key required");
    await expect(deleteDocument(a.id)).rejects.toThrow("patient key required");
    expect(await (await getDocumentBlob(a.id, "patient-a")).text()).toBe("A");
    expect(await deleteDocument(a.id, "patient-a")).toBe(true);
    expect(await getDocumentBlob(a.id, "patient-a")).toBeNull();
    expect(await (await getDocumentBlob(b.id, "patient-b")).text()).toBe("B");
  });
  it("does not allow old responses or recorder previews after returning to the same account", async () => {
    await saveAudioBlob("a", new Blob(["A"]), "synthetic-patient");
    const doc = await addDocument("p", new File(["A"], "a.pdf"));
    const writer = captureAudioWriter("synthetic-patient");
    const pending = [loadAudioBlob("a", "synthetic-patient"), getDocumentBlob(doc.id, "p")];
    fixture.epoch++; fixture.identity = null;
    fixture.epoch++; fixture.identity = A;
    for (const read of pending) await expect(read).rejects.toThrow("session changed");
    expect(writer.isCurrent()).toBe(false);
    await writer.save("late", new Blob(["recoverable"]));
    expect(await (await loadAudioBlob("late", "synthetic-patient")).text()).toBe("recoverable");
    expect(await (await getDocumentBlob(doc.id, "p")).text()).toBe("A");
  });
  it("does not open legacy media or inherit it after role or account reassignment", async () => {
    const legacy = new Blob(["legacy"]);
    db.databases.set("medicalcare-db", new Map([["audio", new Map([["legacy", legacy]])]]));
    expect(await loadAudioBlob("legacy", "synthetic-patient")).toBeNull();
    await saveAudioBlob("a", new Blob(["A"]), "synthetic-patient");
    await addDocument("p", new File(["A"], "a.pdf"));
    for (const identity of [{ ...A, isAdmin: true }, { ...A, userId: "synthetic-new" }]) {
      fixture.identity = identity;
      expect(await loadAudioBlob("a", "synthetic-patient")).toBeNull();
      expect(await listDocuments("p")).toEqual([]);
    }
    expect(db.databases.get("medicalcare-db").get("audio").get("legacy")).toBe(legacy);
    expect(db.open.mock.calls.flat()).not.toContain("medicalcare-db");
  });
  it("fails closed without a verified session before opening a database", async () => {
    fixture.identity = null;
    await expect(loadAudioBlob("a", "synthetic-patient")).rejects.toThrow("Verified local media session required");
    await expect(saveAudioBlob("a", new Blob(["A"]), "synthetic-patient")).rejects.toThrow("Verified local media session required");
    await expect(listDocuments("p")).rejects.toThrow("Verified local media session required");
    await expect(deleteDocument("d", "p")).rejects.toThrow("Verified local media session required");
    expect(() => captureAudioWriter("synthetic-patient")).toThrow("Verified local media session required");
    expect(db.open).not.toHaveBeenCalled();
  });
});
