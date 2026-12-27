import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureAudioWriter, saveAudioBlob, loadAudioBlob, deleteAudioBlob } from "./audioStorage";
import { addDocument, listDocuments, getDocumentBlob, deleteDocument } from "../services/documentsStore";

const fixture = vi.hoisted(() => ({ identity: null }));
vi.mock("../lib/pilotSession.js", () => ({
  syntheticAuth: false, currentPilotIdentity: () => fixture.identity,
  isPilotLoggedIn: () => Boolean(fixture.identity),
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
  db = mockIndexedDB();
  vi.stubGlobal("indexedDB", db);
});
afterEach(() => vi.unstubAllGlobals());

describe("verified account media access", () => {
  it("isolates identical audio IDs, preserves A on B deletion and preserves late recording in A", async () => {
    await saveAudioBlob("same", new Blob(["A"]));
    const writer = captureAudioWriter();
    fixture.identity = B;
    expect(await loadAudioBlob("same")).toBeNull();
    await deleteAudioBlob("same");
    await saveAudioBlob("same", new Blob(["B"]));
    expect(writer.isCurrent()).toBe(false);
    await writer.save("late", new Blob(["late A"]));
    expect(await loadAudioBlob("late")).toBeNull();
    expect(await (await loadAudioBlob("same")).text()).toBe("B");
    fixture.identity = A;
    expect(await (await loadAudioBlob("same")).text()).toBe("A");
    expect(await (await loadAudioBlob("late")).text()).toBe("late A");
  });
  it("does not disclose or remove documents held by a different account", async () => {
    const a = await addDocument("same-patient", new File(["A"], "a.pdf", { type: "application/pdf" }));
    fixture.identity = B;
    expect(await listDocuments("same-patient")).toEqual([]);
    expect(await getDocumentBlob(a.id)).toBeNull();
    await deleteDocument(a.id);
    const b = await addDocument("same-patient", new File(["B"], "b.pdf", { type: "application/pdf" }));
    expect((await listDocuments("same-patient")).map(doc => doc.id)).toEqual([b.id]);
    fixture.identity = A;
    expect((await listDocuments("same-patient")).map(doc => doc.id)).toEqual([a.id]);
    expect(await (await getDocumentBlob(a.id)).text()).toBe("A");
    expect(await getDocumentBlob(b.id)).toBeNull();
  });
  it("blocks pending audio and document reads when identity changes", async () => {
    await saveAudioBlob("a", new Blob(["A"]));
    const doc = await addDocument("p", new File(["A"], "a.pdf"));
    const audioRead = loadAudioBlob("a");
    const documentRead = getDocumentBlob(doc.id);
    fixture.identity = B;
    await expect(audioRead).rejects.toThrow("session changed");
    await expect(documentRead).rejects.toThrow("session changed");
  });
  it("does not open legacy media or inherit it after role or account reassignment", async () => {
    const legacy = new Blob(["legacy"]);
    db.databases.set("medicalcare-db", new Map([["audio", new Map([["legacy", legacy]])]]));
    expect(await loadAudioBlob("legacy")).toBeNull();
    await saveAudioBlob("a", new Blob(["A"]));
    await addDocument("p", new File(["A"], "a.pdf"));
    for (const identity of [{ ...A, isAdmin: true }, { ...A, userId: "synthetic-new" }]) {
      fixture.identity = identity;
      expect(await loadAudioBlob("a")).toBeNull();
      expect(await listDocuments("p")).toEqual([]);
    }
    expect(db.databases.get("medicalcare-db").get("audio").get("legacy")).toBe(legacy);
    expect(db.open.mock.calls.flat()).not.toContain("medicalcare-db");
  });
  it("fails closed without a verified session before opening a database", async () => {
    fixture.identity = null;
    await expect(loadAudioBlob("a")).rejects.toThrow("Verified local media session required");
    await expect(saveAudioBlob("a", new Blob(["A"]))).rejects.toThrow("Verified local media session required");
    await expect(listDocuments("p")).rejects.toThrow("Verified local media session required");
    await expect(deleteDocument("d")).rejects.toThrow("Verified local media session required");
    expect(() => captureAudioWriter()).toThrow("Verified local media session required");
    expect(db.open).not.toHaveBeenCalled();
  });
});
