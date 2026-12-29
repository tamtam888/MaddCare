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

function requirePatientKey(patientKey) {
  if (typeof patientKey !== "string" || !patientKey.trim()) throw new Error("Audio patient key required");
  return patientKey.trim();
}

function linkedTo(record, patientKey) {
  return record?.format === "patient-audio-v1" &&
    record.patientKey === patientKey && record.blob instanceof Blob;
}

// Use the existing store and key. Legacy bare blobs are not overwritten or
// automatically linked; they remain recoverable through the reviewed procedure.
async function saveInScope(scope, audioId, blob, patientKey) {
  if (typeof audioId !== "string" || !audioId.trim() || !(blob instanceof Blob)) throw new Error("Invalid local audio");
  const db = await openDB(scope);
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      let conflict = false;
      const req = store.get(audioId);
      req.onsuccess = () => {
        if (req.result !== undefined && !linkedTo(req.result, patientKey)) {
          conflict = true;
          tx.abort();
          return;
        }
        store.put({format:"patient-audio-v1", patientKey, blob}, audioId);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(new Error(conflict ? "Audio link requires review" : "Local audio write failed"));
    });
  } finally {
    closeQuietly(db);
  }
}

export async function saveAudioBlob(audioId, blob, patientKey) {
  const scope = captureLocalMediaScope();
  const key = requirePatientKey(patientKey);
  await saveInScope(scope, audioId, blob, key);
  scope.assertCurrent();
}

// Capture the original account AND patient before requesting the microphone.
// Late completion preserves the bytes there, never under a different patient.
export function captureAudioWriter(patientKey) {
  const scope = captureLocalMediaScope();
  const key = requirePatientKey(patientKey);
  return { save: (audioId, blob) => saveInScope(scope, audioId, blob, key), isCurrent: scope.isCurrent };
}

export async function loadAudioBlob(audioId, patientKey) {
  const scope = captureLocalMediaScope();
  const key = requirePatientKey(patientKey);
  const db = await openDB(scope);
  try {
    scope.assertCurrent();
    const blob = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(audioId);
      let value = null;
      req.onsuccess = () => { value = linkedTo(req.result, key) ? req.result.blob : null; };
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(tx.error || req.error || new Error("Local audio read failed"));
    });
    scope.assertCurrent();
    return blob;
  } finally {
    closeQuietly(db);
  }
}

export async function deleteAudioBlob(audioId, patientKey) {
  const scope = captureLocalMediaScope();
  const key = requirePatientKey(patientKey);
  const db = await openDB(scope);
  try {
    scope.assertCurrent();
    const removed = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      let deleted = false;
      const req = store.get(audioId);
      req.onsuccess = () => {
        if (!scope.isCurrent()) { tx.abort(); return; }
        if (!linkedTo(req.result, key)) return;
        store.delete(audioId);
        deleted = true;
      };
      tx.oncomplete = () => resolve(deleted);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error("Local audio deletion failed"));
    });
    scope.assertCurrent();
    return removed;
  } finally {
    closeQuietly(db);
  }
}
