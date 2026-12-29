// src/utils/audioStorage.js
import { captureLocalMediaScope } from "./localMediaScope.js";
const DB_NAME = "medicalcare-db";
const STORE_NAME = "audio";
const DB_VERSION = 1;

function openDB(scope) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(scope.databaseName(DB_NAME), DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function closeQuietly(db) {
  try {
    db?.close?.();
  } catch { /* Optional operation failed; retain existing fallback. */ }
}

async function saveInScope(scope, audioId, blob) {
  const db = await openDB(scope);
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(blob, audioId);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error || new Error("Local audio write failed"));
    });
  } finally {
    closeQuietly(db);
  }
}

export async function saveAudioBlob(audioId, blob) {
  const scope = captureLocalMediaScope();
  await saveInScope(scope, audioId, blob);
  scope.assertCurrent();
}

// Capture a write-only capability before the microphone starts. Finishing a
// recording during logout keeps its bytes in the original account, never the
// next account. The caller must not publish a preview after session change.
export function captureAudioWriter() {
  const scope = captureLocalMediaScope();
  return { save: (audioId, blob) => saveInScope(scope, audioId, blob), isCurrent: scope.isCurrent };
}

export async function loadAudioBlob(audioId) {
  const scope = captureLocalMediaScope();
  const db = await openDB(scope);
  try {
    scope.assertCurrent();
    const blob = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(audioId);
      let value = null;
      req.onsuccess = () => { value = req.result || null; };
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(tx.error || req.error || new Error("Local audio read failed"));
    });
    scope.assertCurrent();
    return blob;
  } finally {
    closeQuietly(db);
  }
}

export async function deleteAudioBlob(audioId) {
  const scope = captureLocalMediaScope();
  const db = await openDB(scope);
  try {
    scope.assertCurrent();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(audioId);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error || new Error("Local audio deletion failed"));
    });
    scope.assertCurrent();
  } finally {
    closeQuietly(db);
  }
}
