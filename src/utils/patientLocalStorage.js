import { normalizePatientPreserve } from "./patientModel.js";

const STORAGE_KEY = "patients";

const DB_NAME = "medicalcare_local";
const DB_VERSION = 1;
const STORE_KV = "kv";
const KV_PATIENTS = "patients_v1";

function parseStorageData(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function loadPatientsFromLocalStorage() {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = parseStorageData(raw);
    if (parsed && parsed.length > 0) return parsed.map(normalizePatientPreserve);

    const backupRaw = window.localStorage.getItem(`${STORAGE_KEY}_backup`);
    const backupParsed = parseStorageData(backupRaw);
    if (backupParsed && backupParsed.length > 0) {
      return backupParsed.map(normalizePatientPreserve);
    }

    return [];
  } catch {
    try {
      const backupRaw = window.localStorage.getItem(`${STORAGE_KEY}_backup`);
      const backupParsed = parseStorageData(backupRaw);
      if (backupParsed && Array.isArray(backupParsed)) {
        return backupParsed.map(normalizePatientPreserve);
      }
    } catch { /* Optional operation failed; retain existing fallback. */ }
    return [];
  }
}

function safeWriteLocalBackup(patients) {
  if (typeof window === "undefined") return;

  const safe = Array.isArray(patients) ? patients.map(normalizePatientPreserve) : [];
  let json = "[]";
  try {
    json = JSON.stringify(safe);
  } catch {
    return;
  }

  try {
    window.localStorage.setItem(`${STORAGE_KEY}_backup`, json);
  } catch { /* Optional operation failed; retain existing fallback. */ }
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.indexedDB) {
      reject(new Error("IndexedDB is not available"));
      return;
    }

    const req = window.indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV);
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
  });
}

function idbGet(key) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_KV, "readonly");
        const store = tx.objectStore(STORE_KV);
        const req = store.get(key);

        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error || new Error("IndexedDB get failed"));

        tx.oncomplete = () => db.close();
        tx.onerror = () => {
          try {
            db.close();
          } catch { /* Optional operation failed; retain existing fallback. */ }
        };
      })
  );
}

function idbSet(key, value) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_KV, "readwrite");
        const store = tx.objectStore(STORE_KV);
        const req = store.put(value, key);

        req.onsuccess = () => resolve(true);
        req.onerror = () => reject(req.error || new Error("IndexedDB set failed"));

        tx.oncomplete = () => {
          try {
            db.close();
          } catch { /* Optional operation failed; retain existing fallback. */ }
        };
        tx.onerror = () => {
          try {
            db.close();
          } catch { /* Optional operation failed; retain existing fallback. */ }
        };
      })
  );
}


export { KV_PATIENTS, loadPatientsFromLocalStorage, safeWriteLocalBackup, idbGet, idbSet };
