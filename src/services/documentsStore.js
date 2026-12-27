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
async function transact(stores, mode, execute) {
  const scope = captureLocalMediaScope();
  const db = await openDB(scope);
  try {
    scope.assertCurrent();
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let value;
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error("Local document operation failed"));
      try { execute(tx, result => { value = result; }); }
      catch (error) { tx.abort(); reject(error); }
    });
    scope.assertCurrent();
    return result;
  } finally { db.close(); }
}

export async function listDocuments(patientKey) {
  return transact(STORE_DOCS, "readonly", (tx, done) => {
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
  return transact([STORE_DOCS, STORE_BLOBS], "readwrite", (tx, done) => {
    tx.objectStore(STORE_DOCS).add(meta);
    tx.objectStore(STORE_BLOBS).add({ id, blob: file });
    done(meta);
  });
}

export async function deleteDocument(docId) {
  return transact([STORE_DOCS, STORE_BLOBS], "readwrite", tx => {
    tx.objectStore(STORE_DOCS).delete(docId);
    tx.objectStore(STORE_BLOBS).delete(docId);
  });
}

export async function getDocumentBlob(docId) {
  return transact(STORE_BLOBS, "readonly", (tx, done) => {
    const req = tx.objectStore(STORE_BLOBS).get(docId);
    req.onsuccess = () => done(req.result?.blob ?? null);
  });
}
