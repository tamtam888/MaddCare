import { idbGet, idbSet } from "./patientLocalStorage.js";

// Use the device's calendar day, not UTC, for local recovery checkpoints.
export function localBackupDay(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function buildDailyCheckpoint(existing, snapshot, now = new Date()) {
  const day = localBackupDay(now);
  if (!Array.isArray(snapshot?.patients) || !Array.isArray(snapshot?.pending?.entries)) {
    throw new Error("Invalid patient backup snapshot");
  }
  if (existing != null && (
    existing.version !== 1 ||
    typeof existing.current?.day !== "string" ||
    !Array.isArray(existing.current?.patients) ||
    !Array.isArray(existing.current?.pending?.entries)
  )) throw new Error("Invalid existing backup; refusing to overwrite");
  if (existing?.current?.day > day) {
    throw new Error("Device date moved backwards; refusing to overwrite a newer backup");
  }
  const current = {
    day,
    savedAt: now.toISOString(),
    patients: snapshot.patients,
    pending: snapshot.pending,
  };
  // Two recovery points: the latest committed state today, and the last
  // completed working day. These are not a substitute for an external archive.
  const previous = existing?.current?.day === day
    ? existing.previous ?? null
    : existing?.current ?? null;
  return { version: 1, current, previous };
}

export async function saveDailyCheckpoint(scope, snapshot, now = new Date()) {
  if (!scope) throw new Error("Missing backup scope");
  const key = `patients_daily_backup_v1:${scope}`;
  const existing = await idbGet(key);
  const backup = buildDailyCheckpoint(existing, snapshot, now);
  await idbSet(key, backup);
  return backup.current.day;
}
