// REVIEW ONLY. Writes a new encrypted external archive via the existing
// verified folder writer; never writes or restores clinical app databases.
import { writeVerifiedBackupFile, verifyExistingBackupFile } from "../../src/utils/patientBackupFolder.js";
import { collectScopedMediaInventory, encryptScopedMediaReview, decryptScopedMediaReview } from "./encryptedMediaBackup.js";
import { planPatientBackupRecovery } from "../../src/utils/patientBackupRecovery.js";
import { patientJournalKey } from "../../src/utils/patientIdentity.js";

const FILE_PATTERN = /^MaddCare-media-review-\d{4}-\d{2}-\d{2}-[a-f0-9-]{36}\.encrypted\.json$/;
const MAX_FILE_BYTES = 26 * 1024 * 1024;
const check = (condition, message) => { if (!condition) throw new Error(message); };
const allowed = (scope, isCurrent) => typeof scope === "string" && scope.startsWith("patients_pending_v2:") &&
  typeof isCurrent === "function" && isCurrent(scope) === true;

async function ensureNewFilename(directory, filename) {
  // Fresh random name; never intentionally overwrite a prior archive.
  try {
    await directory.getFileHandle(filename, { create: false });
  } catch (error) {
    if (error?.name === "NotFoundError") return;
    throw error;
  }
  throw new Error("Recovery archive already exists");
}

export async function persistMediaReview({
  directory, checkpoint, scope, isCurrent, authorizePatient, listDocuments, readMedia, passphrase,
} = {}) {
  check(allowed(scope, isCurrent), "Verified recovery scope required");
  const snapshot = structuredClone(checkpoint);
  const day = snapshot?.current?.day;
  check(typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day), "Invalid recovery checkpoint date");
  const request = { checkpoint: snapshot, scope, isCurrent, authorizePatient, listDocuments, readMedia, passphrase };
  const inventory = await collectScopedMediaInventory(request);
  const envelope = await encryptScopedMediaReview({ ...request, inventory });
  // Re-enumerate to detect a changed set of document IDs or bytes during export.
  const latest = await collectScopedMediaInventory(request);
  const sorted = list => JSON.stringify([...list].sort((a, b) => (a.type + a.id).localeCompare(b.type + b.id)));
  check(sorted(inventory) === sorted(latest), "Media inventory changed during backup");
  // Decrypt and verify BEFORE claiming the file is usable.
  await decryptScopedMediaReview({ envelope, scope, isCurrent, authorizePatient, passphrase });
  check(allowed(scope, isCurrent), "Recovery session changed");
  const filename = "MaddCare-media-review-" + day + "-" + globalThis.crypto.randomUUID() + ".encrypted.json";
  check(FILE_PATTERN.test(filename), "Invalid recovery archive filename");
  await ensureNewFilename(directory, filename);
  const guard = () => allowed(scope, isCurrent);
  await writeVerifiedBackupFile(directory, filename, envelope, guard);
  check(await verifyExistingBackupFile(directory, filename, envelope, guard), "Recovery archive read-back failed");
  // Read the actual saved file through the same reopen path used after restart.
  const verified = await openMediaReview({ directory, filename, scope, isCurrent, authorizePatient, passphrase });
  return { filename, verified: true, fileCount: verified.files.length };
}

export async function openMediaReview({ directory, filename, scope, isCurrent, authorizePatient, passphrase } = {}) {
  check(allowed(scope, isCurrent), "Verified recovery scope required");
  check(typeof filename === "string" && FILE_PATTERN.test(filename), "Invalid recovery archive filename");
  check(await directory.queryPermission({ mode: "read" }) === "granted", "Backup folder permission unavailable");
  check(allowed(scope, isCurrent), "Recovery session changed");
  const handle = await directory.getFileHandle(filename, { create: false });
  const file = await handle.getFile();
  check(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= MAX_FILE_BYTES, "Invalid recovery archive size");
  const envelope = JSON.parse(await file.text());
  check(allowed(scope, isCurrent), "Recovery session changed");
  return decryptScopedMediaReview({ envelope, scope, isCurrent, authorizePatient, passphrase });
}

// Use existing additive restore planner; this is a preview, not an import.
// A colliding media ID is held even if its patient metadata is eligible.
export function previewMediaRestore({ review, identity, scope, isCurrent, destination } = {}) {
  check(allowed(scope, isCurrent) && patientJournalKey(identity) === scope &&
    review?.reviewOnly === true && review.scope === scope, "Recovery scope mismatch");
  const ids = field => {
    const values = destination?.[field];
    check(Array.isArray(values) && values.every(id => typeof id === "string"), "Destination inventory unavailable");
    return new Set(values);
  };
  const occupied = new Set([...ids("patientIds"), ...ids("pendingPatientIds")]);
  const audioIds = ids("audioIds");
  const documentIds = ids("documentIds");
  const plan = planPatientBackupRecovery(review.checkpoint, scope, identity, occupied);
  const eligible = new Set(plan.entries.map(entry => entry.patient.idNumber));
  const files = [];
  const held = [];
  check(Array.isArray(review.files), "Missing verified media");
  for (const file of review.files) {
    let reason;
    if (!eligible.has(file.patientId)) reason = "patient-conflict-or-history";
    else if ((file.type === "audio" ? audioIds : documentIds).has(file.id)) reason = "media-conflict";
    if (reason) held.push({ type: file.type, id: file.id, reason });
    else files.push({ type: file.type, id: file.id, patientId: file.patientId });
  }
  // Incomplete candidates must not be reported as recovered patients.
  return { reviewOnly: true, entries: plan.entries, skipped: plan.skipped, files, held };
}
