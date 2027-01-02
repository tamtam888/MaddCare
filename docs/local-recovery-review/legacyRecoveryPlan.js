// REVIEW ONLY. Pure, non-mutating preview; never reads a browser DB, writes
// records, changes ownership, or authorizes a transfer. Future trusted backend
// must supply verified account/assignment evidence and backup verification.
import { patientJournalKey } from "../../src/utils/patientIdentity.js";

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const validId = id => typeof id === "string" && idPattern.test(id);
const requireCondition = (condition, message) => { if (!condition) throw new Error(message); };
const uniqueIndex = (rows, key, label) => {
  requireCondition(Array.isArray(rows), "Invalid " + label);
  const map = new Map();
  for (const row of rows) {
    const id = key(row);
    requireCondition(validId(id) && !map.has(id), "Ambiguous " + label);
    map.set(id, row);
  }
  return map;
};
const recordId = p => p?.idNumber;
const hashInventory = (rows, label) => {
  const indexed = uniqueIndex(rows, x => x?.id, label);
  for (const row of indexed.values()) {
    requireCondition(typeof row.sha256 === "string" && digestPattern.test(row.sha256) &&
      Number.isSafeInteger(row.size) && row.size > 0, "Invalid " + label + " manifest");
  }
  return indexed;
};

function localAudioRefs(patient) {
  const ids = new Set();
  for (const entry of patient?.history ?? []) {
    // URL or data-URL audio is not a local blob identifier.
    for (const id of [entry?.audioId, entry?.audioData]) if (validId(id)) ids.add(id);
  }
  return ids;
}

function addRef(map, key, patientId) {
  if (!validId(key)) return;
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(patientId);
}

export function planLegacyRecovery({
  archive, inventory, target, trustedAssignments, approvedPatientIds, destination,
} = {}) {
  requireCondition(target?.active === true && validId(target.userId) &&
    /^\d{9}$/.test(target.therapistId ?? "") &&
    ["therapist", "admin"].includes(target.role) &&
    target.isAdmin === (target.role === "admin"), "Verified clinical target required");
  const scope = patientJournalKey(target);
  requireCondition(typeof scope === "string" && scope.startsWith("patients_pending_v2:"), "Verified account scope required");
  // Only the same legacy clinical role and therapist identity may be reviewed.
  // A legacy admin archive does not authorize importing another therapist's data.
  const legacyScope = "patients_pending_v1:" + encodeURIComponent(target.therapistId) + ":" + target.role;
  requireCondition(archive?.version === 1 && archive.scope === legacyScope &&
    archive.current?.pending?.version === 1, "Legacy checkpoint scope mismatch");
  requireCondition(inventory?.archiveSha256 && digestPattern.test(inventory.archiveSha256),
    "Backup manifest digest required");

  const patients = uniqueIndex(archive.current.patients, recordId, "patient records");
  const pending = uniqueIndex(archive.current.pending.entries, e => recordId(e?.patient), "pending records");
  for (const [id, entry] of pending) {
    requireCondition(patients.has(id) && typeof entry.revision === "string" && entry.revision &&
      (entry.base == null || recordId(entry.base) === id), "Invalid legacy journal");
  }
  for (const patient of [...patients.values(), ...Array.from(pending.values(), entry => entry.patient)]) {
    requireCondition(Array.isArray(patient.history ?? []), "Invalid legacy history");
  }

  const assignments = uniqueIndex(trustedAssignments, a => a?.patientId, "verified assignments");
  const approved = uniqueIndex(approvedPatientIds, id => id, "approved patient IDs");
  for (const id of approved.keys()) requireCondition(patients.has(id), "Approval references an unknown record");
  const existingPatients = uniqueIndex(destination?.patientIds, id => id, "destination patient IDs");
  const existingPending = uniqueIndex(destination?.pendingPatientIds, id => id, "destination pending IDs");
  const existingAudio = uniqueIndex(destination?.audioIds, id => id, "destination audio IDs");
  const existingDocs = uniqueIndex(destination?.documentIds, id => id, "destination document IDs");
  const audio = hashInventory(inventory.audio, "audio");
  const documents = hashInventory(inventory.documents, "documents");
  const audioRefs = new Map();
  const documentRefs = new Map();
  const effective = new Map();

  // Build reverse indexes across ALL source patients, including unapproved
  // patients. Duplicate references must not be assigned to one by coincidence.
  for (const [id, patient] of patients) {
    const edited = pending.get(id)?.patient ?? patient;
    effective.set(id, edited);
    for (const snapshot of [patient, edited]) {
      for (const audioId of localAudioRefs(snapshot)) addRef(audioRefs, audioId, id);
      addRef(documentRefs, snapshot.medplumId, id);
    }
  }

  const patientCopies = [];
  const heldPatients = [];
  for (const [id, patient] of effective) {
    const entry = pending.get(id);
    const assignment = assignments.get(id);
    let reason;
    if (!approved.has(id)) reason = "not-approved";
    else if (!assignment || assignment.active !== true || assignment.userId !== target.userId ||
        assignment.therapistId !== target.therapistId || assignment.ownerTherapistId !== target.therapistId) reason = "ownership-unverified";
    else if (patients.get(id).therapistId !== target.therapistId ||
        patient.therapistId !== target.therapistId ||
        (entry?.base && entry.base.therapistId !== target.therapistId)) reason = "ownership-conflict";
    else if (entry?.cloudMissing) reason = "cloud-missing-review";
    else if (existingPatients.has(id) || existingPending.has(id)) reason = "destination-conflict";

    if (reason) { heldPatients.push({ patientId: id, reason }); continue; }
    // Copies are quarantined recovery candidates. Never replay an old insert
    // or overwrite current cloud state based on this plan.
    patientCopies.push({
      patientId: id,
      patient: structuredClone(patient),
      base: structuredClone(entry?.base ?? null),
      legacyRevision: entry?.revision ?? null,
      insertAttempted: entry?.insertAttempted === true,
      recoveryOnly: true,
    });
  }

  const eligible = new Set(patientCopies.map(row => row.patientId));
  const audioCopies = [];
  const documentCopies = [];
  const heldMedia = [];
  for (const [id, blob] of audio) {
    const refs = audioRefs.get(id);
    const patientId = refs?.size === 1 ? [...refs][0] : null;
    const reason = !refs?.size ? "orphan" : !patientId ? "ambiguous-reference" :
      !eligible.has(patientId) ? "patient-held" :
      !localAudioRefs(effective.get(patientId)).has(id) ? "removed-reference" :
      existingAudio.has(id) ? "destination-conflict" : null;
    if (reason) heldMedia.push({ type: "audio", id, reason });
    else audioCopies.push({ id, patientId, sha256: blob.sha256, size: blob.size });
  }
  // Missing audio bytes are visible in the preview, not silently forgotten.
  for (const patientId of eligible) for (const id of localAudioRefs(effective.get(patientId))) {
    if (!audio.has(id)) heldMedia.push({ type: "audio", id, reason: "missing-source-blob" });
  }
  for (const [id, doc] of documents) {
    const refs = documentRefs.get(doc.patientKey);
    const patientId = refs?.size === 1 ? [...refs][0] : null;
    const reason = !refs?.size ? "orphan" : !patientId ? "ambiguous-reference" :
      !eligible.has(patientId) ? "patient-held" :
      effective.get(patientId).medplumId !== doc.patientKey ||
        assignments.get(patientId).medplumId !== doc.patientKey ? "document-key-unverified" :
      existingDocs.has(id) ? "destination-conflict" : null;
    if (reason) heldMedia.push({ type: "document", id, reason });
    else documentCopies.push({ id, patientId, patientKey: doc.patientKey, sha256: doc.sha256, size: doc.size });
  }

  // A preview is not a migration. Held records stay in the legacy archive.
  // Copy/activation requires rechecking the source bytes, current assignment
  // and destination atomically; do not send these clinical objects to logs.
  return {
    scope, archiveSha256: inventory.archiveSha256, patientCopies, audioCopies, documentCopies, heldPatients, heldMedia,
    counts: { patientsReady: patientCopies.length, patientsHeld: heldPatients.length,
      audioReady: audioCopies.length, documentsReady: documentCopies.length, mediaHeld: heldMedia.length },
  };
}

// Independent source verification for a staged migration. The caller must
// decrypt/parse the exact verified archive bytes and recheck assignments at
// activation. This function never copies or writes a source or destination.
export async function verifyLegacyBytes(bytes, expectedSha256, expectedSize) {
  if (!(bytes instanceof Uint8Array) || !digestPattern.test(expectedSha256 ?? "") ||
      (expectedSize !== undefined && bytes.byteLength !== expectedSize)) return false;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return actual === expectedSha256;
}

// Prepare an in-memory, verified review bundle from the exact archive bytes.
// No app storage or cloud writes. Keep this out of live routes and logs.
// decodeArchive is a trusted local decrypt/parse adapter; readMedia is a
// read-only adapter to the approved backup, never a browser-supplied URL.
export async function prepareVerifiedLegacyBundle({
  archiveBytes, inventory, decodeArchive, readMedia, ...review
} = {}) {
  requireCondition(archiveBytes instanceof Uint8Array &&
    typeof decodeArchive === "function" && typeof readMedia === "function", "Invalid backup reader");
  const memoryLimit = 32 * 1024 * 1024;
  requireCondition(archiveBytes.byteLength <= memoryLimit, "Recovery bundle exceeds memory review limit");
  const snapshot = archiveBytes.slice();
  const manifest = structuredClone(inventory);
  const reviewSnapshot = structuredClone({
    target: review.target, trustedAssignments: review.trustedAssignments,
    approvedPatientIds: review.approvedPatientIds, destination: review.destination,
  });
  requireCondition(await verifyLegacyBytes(snapshot, manifest?.archiveSha256), "Archive integrity check failed");
  const archive = await decodeArchive(snapshot);
  const plan = planLegacyRecovery({ ...reviewSnapshot, archive, inventory: manifest });
  const files = [
    ...plan.audioCopies.map(item => ({ ...item, type: "audio" })),
    ...plan.documentCopies.map(item => ({ ...item, type: "document" })),
  ];
  // A conservative review-only bound for a portable device. Large backups
  // require an explicitly designed streaming/encrypted staging workflow.
  requireCondition(files.reduce((sum, file) => sum + file.size, snapshot.byteLength) <= memoryLimit,
    "Recovery bundle exceeds memory review limit");
  const media = [];
  for (const file of files) {
    const original = await readMedia(file.type, file.id);
    requireCondition(original instanceof Uint8Array && original.byteLength === file.size, "Media integrity check failed");
    const bytes = original.slice();
    requireCondition(await verifyLegacyBytes(bytes, file.sha256, file.size), "Media integrity check failed");
    media.push({ ...file, bytes });
  }
  // Not importable into clinical storage. No implicit success confirmation
  // or auto-sync: approval, live permission recheck, conflict recheck, and
  // persistent encrypted staging must precede an actual transfer.
  return { reviewOnly: true, plan, media };
}
