// Review candidate only. No application routes, database I/O or restore writes.
// Reuse the existing encrypted checkpoint format internally; a separate outer
// marker prevents the old restore UI from silently ignoring the media payload.
import { encryptPatientBackup, decryptPatientBackup, toBase64, fromBase64 } from "../../src/utils/encryptedPatientBackup.js";
import { verifyLegacyBytes } from "./legacyRecoveryPlan.js";

const FORMAT = "maddcare-encrypted-media-review";
const MAX_RAW_BYTES = 8 * 1024 * 1024;
const MAX_CIPHERTEXT_CHARS = 24 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const validId = value => typeof value === "string" && ID.test(value);
const check = (condition, message) => { if (!condition) throw new Error(message); };
const fileKey = file => file.type + ":" + file.id;

function requireScope(scope, isCurrent) {
  check(typeof scope === "string" && scope.startsWith("patients_pending_v2:") &&
    typeof isCurrent === "function" && isCurrent(scope) === true, "Verified backup scope required");
}

function indexCheckpoint(checkpoint, scope) {
  check(checkpoint?.version === 1 && checkpoint.scope === scope &&
    !Object.hasOwn(checkpoint, "mediaReview"), "Checkpoint scope or format mismatch");
  const audio = new Map();
  const patientKeys = new Map();
  const patientIds = new Set();
  const add = (index, key, patientId) => {
    if (!validId(key)) return;
    if (!index.has(key)) index.set(key, new Set());
    index.get(key).add(patientId);
  };
  for (const snapshot of [checkpoint.current, checkpoint.previous]) {
    if (snapshot == null) continue;
    check(Array.isArray(snapshot.patients) && snapshot.pending?.version === 1 &&
      Array.isArray(snapshot.pending.entries), "Invalid checkpoint");
    const ids = new Set();
    for (const patient of snapshot.patients) {
      check(validId(patient?.idNumber) && !ids.has(patient.idNumber), "Ambiguous checkpoint patient");
      ids.add(patient.idNumber);
      patientIds.add(patient.idNumber);
    }
    const pendingIds = new Set();
    const records = [...snapshot.patients];
    for (const entry of snapshot.pending.entries) {
      const id = entry?.patient?.idNumber;
      check(ids.has(id) && !pendingIds.has(id) && typeof entry.revision === "string" &&
        (entry.base == null || entry.base.idNumber === id), "Invalid checkpoint journal");
      pendingIds.add(id);
      records.push(entry.patient);
      if (entry.base) records.push(entry.base);
    }
    for (const patient of records) {
      check(Array.isArray(patient.history ?? []), "Invalid checkpoint history");
      add(patientKeys, patient.medplumId, patient.idNumber);
      for (const item of patient.history ?? []) {
        for (const ref of [item?.audioId, item?.audioData]) {
          // Inline data and remote URLs are already references in the encrypted
          // checkpoint; this archive does not retrieve remote media.
          if (validId(ref)) add(audio, ref, patient.idNumber);
        }
      }
    }
  }
  check(checkpoint.current != null, "Missing current checkpoint");
  return { audio, patientKeys, patientIds };
}

function validateInventory(inventory, index) {
  check(Array.isArray(inventory), "Missing verified media inventory");
  const seen = new Set();
  const audioSeen = new Set();
  let total = 0;
  for (const file of inventory) {
    check(file && ["audio", "document"].includes(file.type) && validId(file.id) &&
      validId(file.patientId) && Number.isSafeInteger(file.size) && file.size > 0 &&
      typeof file.mimeType === "string" && file.mimeType.length <= 128 &&
      typeof file.sha256 === "string" && SHA256.test(file.sha256) &&
      !seen.has(fileKey(file)), "Invalid or duplicate media manifest");
    seen.add(fileKey(file));
    total += file.size;
    check(total <= MAX_RAW_BYTES, "Media review archive exceeds memory limit");
    if (file.type === "audio") {
      const refs = index.audio.get(file.id);
      check(refs?.size === 1 && refs.has(file.patientId), "Audio reference missing or ambiguous");
      audioSeen.add(file.id);
    } else {
      const refs = index.patientKeys.get(file.patientKey);
      check(refs?.size === 1 && refs.has(file.patientId) &&
        typeof file.filename === "string" && file.filename.length > 0 && file.filename.length <= 255 &&
        typeof file.createdAt === "string" && Number.isFinite(Date.parse(file.createdAt)),
      "Document reference missing or ambiguous");
    }
  }
  for (const [id, refs] of index.audio) {
    check(refs.size === 1 && audioSeen.has(id), "Referenced local audio missing from inventory");
  }
  return total;
}

async function requirePatientAccess(index, scope, isCurrent, authorizePatient) {
  check(typeof authorizePatient === "function", "Verified patient access adapter required");
  for (const patientId of index.patientIds) {
    requireScope(scope, isCurrent);
    check(await authorizePatient(patientId) === true, "Patient backup access not verified");
    requireScope(scope, isCurrent);
  }
}

// Build the manifest from the trusted scoped stores. The caller must supply
// the real, reviewed authorization and document-list adapters before rollout.
export async function collectScopedMediaInventory({
  checkpoint, scope, isCurrent, authorizePatient, listDocuments, readMedia,
} = {}) {
  requireScope(scope, isCurrent);
  check(typeof listDocuments === "function" && typeof readMedia === "function", "Scoped media adapters required");
  const snapshot = structuredClone(checkpoint);
  const index = indexCheckpoint(snapshot, scope);
  await requirePatientAccess(index, scope, isCurrent, authorizePatient);
  const inventory = [];
  let total = new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
  async function add(item) {
    requireScope(scope, isCurrent);
    const blob = await readMedia(item.type, item.id, item.type === "audio" ? item.patientId : item.patientKey);
    requireScope(scope, isCurrent);
    check(blob instanceof Blob && blob.size > 0 && (item.size === undefined || item.size === blob.size) &&
      (item.mimeType === undefined || item.mimeType === blob.type), "Media file missing or changed");
    total += blob.size;
    check(total <= MAX_RAW_BYTES, "Media review archive exceeds memory limit");
    const digest = await globalThis.crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    requireScope(scope, isCurrent);
    inventory.push({ ...item, size: blob.size, mimeType: blob.type,
      sha256: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") });
  }
  for (const [id, refs] of index.audio) {
    check(refs.size === 1, "Audio reference missing or ambiguous");
    await add({ type: "audio", id, patientId: [...refs][0] });
  }
  for (const [patientKey, refs] of index.patientKeys) {
    check(refs.size === 1, "Document reference missing or ambiguous");
    requireScope(scope, isCurrent);
    const docs = await listDocuments(patientKey);
    requireScope(scope, isCurrent);
    check(Array.isArray(docs), "Document inventory unavailable");
    for (const doc of docs) {
      check(doc?.patientKey === patientKey && validId(doc.id), "Document reference missing or ambiguous");
      await add({ type: "document", id: doc.id, patientKey, patientId: [...refs][0],
        filename: doc.filename, size: doc.size, mimeType: doc.mimeType, createdAt: doc.createdAt });
    }
  }
  validateInventory(inventory, index);
  await requirePatientAccess(index, scope, isCurrent, authorizePatient);
  return inventory;
}

// Trusted caller must supply a complete, account-scoped inventory (including
// all document metadata) and read-only byte adapter. This module cannot prove
// completeness of the document inventory without the future scoped exporter.
export async function encryptScopedMediaReview({
  checkpoint, inventory, scope, isCurrent, authorizePatient, readMedia, passphrase,
} = {}) {
  requireScope(scope, isCurrent);
  check(typeof readMedia === "function", "Missing scoped media reader");
  const snapshot = structuredClone(checkpoint);
  const manifest = structuredClone(inventory);
  const index = indexCheckpoint(snapshot, scope);
  const total = validateInventory(manifest, index);
  await requirePatientAccess(index, scope, isCurrent, authorizePatient);
  const checkpointSize = new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
  check(checkpointSize + total <= MAX_RAW_BYTES, "Media review archive exceeds memory limit");
  const files = [];
  for (const item of manifest) {
    requireScope(scope, isCurrent);
    const blob = await readMedia(item.type, item.id, item.type === "audio" ? item.patientId : item.patientKey);
    requireScope(scope, isCurrent);
    check(blob instanceof Blob && blob.size === item.size && blob.type === item.mimeType, "Media file missing or changed");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    check(await verifyLegacyBytes(bytes, item.sha256, item.size), "Media integrity check failed");
    files.push({ ...item, bytesBase64: toBase64(bytes) });
  }
  await requirePatientAccess(index, scope, isCurrent, authorizePatient);
  const encrypted = await encryptPatientBackup({ ...snapshot, mediaReview: { format: FORMAT, version: 1, files } }, passphrase);
  await requirePatientAccess(index, scope, isCurrent, authorizePatient);
  check(encrypted.ciphertext.length <= MAX_CIPHERTEXT_CHARS, "Encrypted review archive exceeds memory limit");
  return { format: FORMAT, version: 1, encrypted };
}

export async function decryptScopedMediaReview({ envelope, scope, isCurrent, authorizePatient, passphrase } = {}) {
  requireScope(scope, isCurrent);
  check(envelope?.format === FORMAT && envelope.version === 1 &&
    typeof envelope.encrypted?.ciphertext === "string" &&
    envelope.encrypted.ciphertext.length <= MAX_CIPHERTEXT_CHARS, "Unsupported or oversized media review archive");
  const decoded = await decryptPatientBackup(envelope.encrypted, passphrase);
  requireScope(scope, isCurrent);
  const { mediaReview, ...checkpoint } = decoded;
  check(mediaReview?.format === FORMAT && mediaReview.version === 1 && Array.isArray(mediaReview.files),
    "Missing protected media manifest");
  const index = indexCheckpoint(checkpoint, scope);
  await requirePatientAccess(index, scope, isCurrent, authorizePatient);
  const manifest = mediaReview.files.map(({ bytesBase64, ...item }) => {
    check(typeof bytesBase64 === "string" && bytesBase64.length <= Math.ceil(MAX_RAW_BYTES / 3) * 4, "Invalid encoded media bytes");
    return item;
  });
  const total = validateInventory(manifest, index);
  check(new TextEncoder().encode(JSON.stringify(checkpoint)).byteLength + total <= MAX_RAW_BYTES,
    "Media review archive exceeds memory limit");
  const files = [];
  for (let i = 0; i < manifest.length; i++) {
    requireScope(scope, isCurrent);
    const item = manifest[i];
    const encoded = mediaReview.files[i].bytesBase64;
    const bytes = fromBase64(encoded);
    check(toBase64(bytes) === encoded && await verifyLegacyBytes(bytes, item.sha256, item.size), "Media integrity check failed");
    files.push({ ...item, bytes });
  }
  await requirePatientAccess(index, scope, isCurrent, authorizePatient);
  // Review only: no cloud synchronization, database writes or overwrite.
  return { reviewOnly: true, scope, checkpoint, files };
}
