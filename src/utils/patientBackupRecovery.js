import { trimId } from "./fhirPatient.js";
import { normalizePatientPreserve, safeUuid } from "./patientModel.js";
import { filterPatientsByIdentity } from "./patientIdentity.js";

// Recovery is deliberately additive. Existing IDs, including hidden records,
// are reserved. Restored copies remain local until reviewed against the cloud.
export function planPatientBackupRecovery(backup, scope, identity, occupiedIds) {
  if (!scope || backup?.scope !== scope || !identity.therapistId || identity.therapistId === "local-therapist") {
    throw new Error("Backup scope does not match the current account");
  }
  const current = backup.current;
  if (backup.version !== 1 || !Array.isArray(current?.patients) ||
      current.pending?.version !== 1 || !Array.isArray(current.pending.entries)) {
    throw new Error("Invalid recovery checkpoint");
  }
  const patientsById = new Map();
  for (const raw of current.patients) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid patient record");
    const id = trimId(raw.idNumber);
    if (!id || patientsById.has(id)) throw new Error("Invalid or duplicate patient ID");
    const patient = normalizePatientPreserve(raw);
    if (!filterPatientsByIdentity([patient], identity.therapistId, identity.isAdmin).length) {
      throw new Error("Backup contains records outside the current scope");
    }
    patientsById.set(id, patient);
  }
  const pendingById = new Map();
  for (const entry of current.pending.entries) {
    const id = trimId(entry?.patient?.idNumber);
    if (!id || !patientsById.has(id) || pendingById.has(id) || typeof entry.revision !== "string") {
      throw new Error("Invalid pending recovery entry");
    }
    if (!filterPatientsByIdentity([entry.patient], identity.therapistId, identity.isAdmin).length) {
      throw new Error("Pending record is outside the current scope");
    }
    pendingById.set(id, entry);
  }
  const entries = [];
  let skipped = 0;
  for (const [id, patient] of patientsById) {
    if (occupiedIds.has(id)) {
      skipped++;
      continue;
    }
    const pending = pendingById.get(id);
    entries.push({
      revision: safeUuid(),
      base: pending?.base ?? null,
      patient: pending ? normalizePatientPreserve(pending.patient) : patient,
      recoveryOnly: true,
      ...(pending?.cloudMissing ? { cloudMissing: true } : {}),
    });
  }
  return { entries, skipped };
}
