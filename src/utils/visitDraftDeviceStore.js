import { createStore, get, update } from "idb-keyval";
import { encryptVisitDraft, decryptVisitDraft } from "./encryptedVisitDraft.js";

let deviceStore;
const browserStorage = {
  read(key) {
    deviceStore ??= createStore("maddcare-encrypted-drafts-v1", "drafts");
    return get(key, deviceStore);
  },
  async replace(key, expectedRevision, next, isCurrent) {
    deviceStore ??= createStore("maddcare-encrypted-drafts-v1", "drafts");
    let replaced = false;
    await update(key, previous => {
      if (!isCurrent() || (previous?.revision ?? null) !== expectedRevision) return previous ?? null;
      replaced = true;
      // A null tombstone contains no clinical data or identifier.
      return next;
    }, deviceStore);
    return replaced;
  },
};

async function scopeKey(scope) {
  const bytes = new TextEncoder().encode(JSON.stringify([scope.accountKey, scope.patientKey]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

// A caller supplies a verified, patient-bound editor lease. Nothing is
// automatically persisted; each write requires an explicit passphrase.
export function createVisitDraftDeviceStore(scope, isCurrent, storage = browserStorage) {
  const assertCurrent = () => {
    if (!scope?.accountKey || !scope?.patientKey || !isCurrent()) throw new Error("Draft access changed");
  };
  const key = async () => {
    assertCurrent();
    const result = await scopeKey(scope);
    assertCurrent();
    return result;
  };
  return {
    async save(snapshot, passphrase, expectedRevision = null) {
      if (snapshot.audioId && !snapshot.audioBlob) throw new Error("Draft audio unavailable");
      const id = await key();
      const envelope = await encryptVisitDraft(scope, snapshot, passphrase);
      assertCurrent();
      const revision = crypto.randomUUID();
      if (!await storage.replace(id, expectedRevision, { revision, envelope }, isCurrent)) throw new Error("Draft checkpoint changed");
      assertCurrent();
      return revision;
    },
    async restore(passphrase) {
      const id = await key();
      const record = await storage.read(id);
      assertCurrent();
      if (!record) return null;
      const draft = await decryptVisitDraft(scope, record.envelope, passphrase);
      assertCurrent();
      // Do not expose a snapshot that was replaced or removed during decryption.
      const latest = await storage.read(id);
      assertCurrent();
      if (latest?.revision !== record.revision) throw new Error("Draft checkpoint changed");
      return { draft, revision: record.revision };
    },
    async remove(expectedRevision) {
      const id = await key();
      if (!expectedRevision) {
        const record = await storage.read(id);
        assertCurrent();
        if (!record) return false;
        expectedRevision = record.revision;
      }
      if (!await storage.replace(id, expectedRevision, null, isCurrent)) throw new Error("Draft checkpoint changed");
      assertCurrent();
      return true;
    },
  };
}
