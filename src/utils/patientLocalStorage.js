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

function loadPatientsFromLocalStorage(scope) {
  if (typeof window === "undefined") return [];
  // The primary key is a legacy import/migration source. The backup is
  // written after each committed IndexedDB save, including intentional [].
  const keys = scope === undefined ? [`${STORAGE_KEY}_backup`, STORAGE_KEY] : [`${STORAGE_KEY}_backup:${scope}`];
  if (scope === null) return [];
  for (const key of keys) {
    try {
      const parsed = parseStorageData(window.localStorage.getItem(key));
      if (parsed !== null) return parsed.map(normalizePatientPreserve);
    } catch {
      // Try the other recovery source without modifying either key.
    }
  }
  return [];
}

function safeWriteLocalBackup(patients, scope) {
  if (typeof window === "undefined" || scope === null) return;

  const safe = Array.isArray(patients) ? patients.map(normalizePatientPreserve) : [];
  let json = "[]";
  try {
    json = JSON.stringify(safe);
  } catch {
    return;
  }

  try {
    window.localStorage.setItem(scope === undefined ? `${STORAGE_KEY}_backup` : `${STORAGE_KEY}_backup:${scope}`, json);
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

        let value = null;
        req.onsuccess = () => { value = req.result ?? null; };
        tx.oncomplete = () => {
          db.close();
          resolve(value);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(tx.error || req.error || new Error("IndexedDB read failed"));
        };
      })
  );
}

function idbSet(key, value, additionalEntries = []) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_KV, "readwrite");
        const store = tx.objectStore(STORE_KV);
        // The cache and its pending-change journal must commit together.
        store.put(value, key);
        for (const [entryKey, entryValue] of additionalEntries) {
          store.put(entryValue, entryKey);
        }
        tx.oncomplete = () => {
          db.close();
          resolve(true);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(tx.error || new Error("IndexedDB transaction failed"));
        };
      })
  );
}


export { KV_PATIENTS, loadPatientsFromLocalStorage, safeWriteLocalBackup, idbGet, idbSet };
