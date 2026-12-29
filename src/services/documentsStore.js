import { captureLocalMediaScope } from "../utils/localMediaScope.js";

const DB_NAME = "medicalcare_documents_v1";
const DB_VERSION = 1;
const STORE_DOCS = "documents";
const STORE_BLOBS = "document_blobs";

function openDB(scope) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(scope.databaseName(DB_NAME), DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      if (!db.objectStoreNames.contains(STORE_DOCS)) {
        const store = db.createObjectStore(STORE_DOCS, { keyPath: "id" });
        store.createIndex("patientKey", "patientKey", { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: "id" });
      }
    };

    req.onsuccess = (e) => resolve(e.target.result);
    req.onerror = (e) => reject(e.target.error);
  });
}

const SUPPORTED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

export function isSupportedDocumentFile(file) {
  return SUPPORTED_MIME_TYPES.has(file?.type);
}

export function inferDocKind(meta) {
  const mime = String(meta?.mimeType || "").toLowerCase();
  if (mime === "application/pdf") return "pdf";
  if (mime.startsWith("image/")) return "image";
  if (
    mime ===
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  )
    return "docx";
  return "file";
}

// One transaction per operation; return results only while the captured
// account is still current and always release the database connection.
async function transact(stores, mode, patientKey, execute) {
  const scope = captureLocalMediaScope();
  if (typeof patientKey !== "string" || !patientKey.trim()) {
    throw new Error("Document patient key required");
  }
  const db = await openDB(scope);
  try {
    scope.assertCurrent();
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let value;
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error("Local document operation failed"));
      try { execute(tx, result => { value = result; }, scope); }
      catch (error) { tx.abort(); reject(error); }
    });
    scope.assertCurrent();
    return result;
  } finally { db.close(); }
}

export async function listDocuments(patientKey) {
  return transact(STORE_DOCS, "readonly", patientKey, (tx, done) => {
    const req = tx.objectStore(STORE_DOCS).index("patientKey").getAll(patientKey);
    req.onsuccess = () => done((req.result || []).sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    ));
  });
}

export async function addDocument(patientKey, file) {
  const id = crypto.randomUUID();
  const meta = {
    id,
    patientKey,
    filename: file.name,
    mimeType: file.type,
    size: file.size,
    createdAt: new Date().toISOString(),
  };
  return transact([STORE_DOCS, STORE_BLOBS], "readwrite", patientKey, (tx, done) => {
    tx.objectStore(STORE_DOCS).add(meta);
    tx.objectStore(STORE_BLOBS).add({ id, blob: file });
    done(meta);
  });
}

// A document ID is not proof that it belongs to the selected patient.
// Check the metadata and access the blob within the same IDB transaction.
export async function deleteDocument(docId, patientKey) {
  return transact([STORE_DOCS, STORE_BLOBS], "readwrite", patientKey, (tx, done, scope) => {
    const docs = tx.objectStore(STORE_DOCS);
    const req = docs.get(docId);
    req.onsuccess = () => {
      if (!scope.isCurrent()) { tx.abort(); return; }
      if (req.result?.patientKey !== patientKey) { done(false); return; }
      docs.delete(docId);
      tx.objectStore(STORE_BLOBS).delete(docId);
      done(true);
    };
  });
}

export async function getDocumentBlob(docId, patientKey) {
  return transact([STORE_DOCS, STORE_BLOBS], "readonly", patientKey, (tx, done, scope) => {
    const req = tx.objectStore(STORE_DOCS).get(docId);
    req.onsuccess = () => {
      if (!scope.isCurrent()) { tx.abort(); return; }
      if (req.result?.patientKey !== patientKey) { done(null); return; }
      const blob = tx.objectStore(STORE_BLOBS).get(docId);
      blob.onsuccess = () => done(blob.result?.blob ?? null);
    };
  });
}
