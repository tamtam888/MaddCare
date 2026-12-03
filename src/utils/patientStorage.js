// src/utils/patientStorage.js
const STORAGE_KEY = "patients";
const BACKUP_KEYS = [
  "patientsBackup",
  "patients:backup",
  "patients_backup",
  "patients:main",
  "patients_main",
];

const isDev = import.meta.env.DEV;

function isBadRaw(raw) {
  const s = String(raw ?? "").trim();
  return s === "" || s === "null" || s === "undefined";
}

function safeParseArray(raw, label) {
  if (raw === null || raw === undefined) return null;
  if (isBadRaw(raw)) return null;

  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (isDev) console.warn(`[patientStorage] ${label} is not an array, ignoring`, parsed);
    return null;
  } catch (e) {
    if (isDev) console.warn(`[patientStorage] Failed to parse ${label}, ignoring`, e);
    return null;
  }
}

function ensureArray(v) {
  return Array.isArray(v) ? v : [];
}

function normalizeHistory(history) {
  if (!history) return [];
  if (Array.isArray(history)) return history.filter(Boolean);
  if (typeof history === "object") return Object.values(history).filter(Boolean);
  return [];
}

function normalizeExercises(exercises) {
  if (!exercises) return [];
  if (Array.isArray(exercises)) return exercises.filter(Boolean);
  if (typeof exercises === "object") return Object.values(exercises).filter(Boolean);
  return [];
}

function normalizeGoals(goals) {
  if (!goals) return [];
  if (Array.isArray(goals)) return goals.filter(Boolean);
  if (typeof goals === "object") return Object.values(goals).filter(Boolean);
  return [];
}

function normalizeCarePlan(cp) {
  if (!cp || typeof cp !== "object") return null;
  return {
    ...cp,
    goals: normalizeGoals(cp.goals),
    exercises: normalizeExercises(cp.exercises),
  };
}

function normalizeCarePlanDraft(cp) {
  return normalizeCarePlan(cp);
}

function normalizeCarePlans(carePlans) {
  if (!carePlans) return [];
  if (Array.isArray(carePlans)) return carePlans.map(normalizeCarePlan).filter(Boolean);
  if (typeof carePlans === "object")
    return Object.values(carePlans).map(normalizeCarePlan).filter(Boolean);
  return [];
}

function normalizePatient(p) {
  if (!p || typeof p !== "object") return null;
  return {
    ...p,
    history: normalizeHistory(p.history),
    reports: ensureArray(p.reports).filter(Boolean),
    carePlanDraft: normalizeCarePlanDraft(p.carePlanDraft),
    carePlans: normalizeCarePlans(p.carePlans),
  };
}

function normalizePatients(patients) {
  if (!Array.isArray(patients)) return [];
  return patients.map(normalizePatient).filter(Boolean);
}

function writeAll(patients) {
  const safe = normalizePatients(patients);
  const json = JSON.stringify(safe);

  window.localStorage.setItem(STORAGE_KEY, json);
  window.localStorage.setItem("patients:backup", json);
  window.localStorage.setItem("patients_backup", json);
  window.localStorage.setItem("patientsBackup", json);
  window.localStorage.setItem("patients:main", json);
  window.localStorage.setItem("patients_main", json);

  if (isDev) console.log("[patientStorage] Saved patients:", safe.length);
}

export function loadPatientsFromStorage() {
  try {
    if (typeof window === "undefined") return [];

    const rawPrimary = window.localStorage.getItem(STORAGE_KEY);
    const primary = safeParseArray(rawPrimary, STORAGE_KEY);
    if (primary) return normalizePatients(primary);

    for (const key of BACKUP_KEYS) {
      const raw = window.localStorage.getItem(key);
      const arr = safeParseArray(raw, key);
      if (arr) {
        const normalized = normalizePatients(arr);
        try {
          writeAll(normalized);
          if (isDev) console.log(`[patientStorage] Migrated from ${key} -> ${STORAGE_KEY}`);
        } catch { /* Optional operation failed; retain existing fallback. */ }
        return normalized;
      }
    }

    return [];
  } catch (error) {
    console.error("[patientStorage] Failed to load patients", error);
    return [];
  }
}

export function savePatientsToStorage(patients) {
  try {
    if (typeof window === "undefined") return;
    if (!Array.isArray(patients)) {
      if (isDev) console.warn("[patientStorage] Refusing to save non-array patients value:", patients);
      return;
    }
    writeAll(patients);
  } catch (error) {
    console.error("[patientStorage] Failed to save patients", error);
  }
}
