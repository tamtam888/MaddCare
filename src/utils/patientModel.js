import { ensureArray, trimId, normalizePatient } from "./fhirPatient.js";

const safeUuid = () => {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
};

const normalizePatientPreserve = (patient) => {
  const base = normalizePatient(patient);

  // PatientForm creates patients with street/city/zipCode but no address string.
  // PatientDetailsPage reads address. Synthesize it so both views stay consistent.
  const existingAddr = typeof base.address === 'string' ? base.address.trim() : '';
  const address = existingAddr || [base.street, base.city, base.zipCode].filter(Boolean).join(', ');

  return {
    ...base,
    address: address || base.address,
    history: ensureArray(patient?.history ?? base?.history),
    reports: ensureArray(patient?.reports ?? base?.reports),
    carePlans: ensureArray(patient?.carePlans ?? base?.carePlans),
    medplumId: patient?.medplumId ?? base?.medplumId ?? null,
    medplumSyncedAt: patient?.medplumSyncedAt ?? null,
    medplumSyncStatus: patient?.medplumSyncStatus ?? "local",
    allowedTherapists: ensureArray(patient?.allowedTherapists),
  };
};

// Compare JSON-shaped snapshots conservatively. A different server snapshot
// is a conflict, not permission to overwrite a more recent clinical record.
function sameSnapshot(a, b) {
  if (!a || !b) return a === b;
  const stable = value => JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]]))
      : v
  );
  return stable(normalizePatientPreserve(a)) === stable(normalizePatientPreserve(b));
}

function preferNonEmpty(existingValue, incomingValue) {
  if (incomingValue === undefined || incomingValue === null) return existingValue;

  if (typeof incomingValue === "string") {
    const t = incomingValue.trim();
    return t === "" ? existingValue : incomingValue;
  }

  if (Array.isArray(incomingValue)) {
    return incomingValue.length === 0 ? existingValue : incomingValue;
  }

  return incomingValue;
}

function mergeNonEmptyFields(existing, incoming) {
  const out = { ...existing };
  for (const [k, v] of Object.entries(incoming || {})) {
    out[k] = preferNonEmpty(out[k], v);
  }
  return out;
}

function mergeUniqueById(list, makeFallbackId) {
  const out = [];
  const seen = new Set();
  ensureArray(list).forEach((item, idx) => {
    const id = item?.id || makeFallbackId(item, idx);
    if (!id) return;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ ...item, id: item?.id || id });
  });
  return out;
}

function mergePatients(prev, incoming, historyByIdNumber, reportsByIdNumber, carePlansByIdNumber) {
  const map = new Map();

  ensureArray(prev).forEach((p) => {
    const key = trimId(p.idNumber || p.id || p.medplumId);
    if (!key) return;
    map.set(key, normalizePatientPreserve(p));
  });

  ensureArray(incoming).forEach((imp) => {
    const key = trimId(imp.idNumber || imp.id || imp.medplumId);
    if (!key) return;

    const existing = map.get(key);

    const importedHistory = (historyByIdNumber?.get?.(key) ?? imp?.history) || [];
    const importedReports = (reportsByIdNumber?.get?.(key) ?? imp?.reports) || [];
    const importedCarePlans = (carePlansByIdNumber?.get?.(key) ?? imp?.carePlans) || [];

    if (existing) {
      const mergedHistory = mergeUniqueById(
        [...ensureArray(existing.history), ...ensureArray(importedHistory)],
        (item) => `${item?.date || ""}-${item?.title || ""}-${item?.summary || ""}`
      );

      const mergedReports = mergeUniqueById(
        [...ensureArray(existing.reports), ...ensureArray(importedReports)],
        (report) => `${report?.date || ""}-${report?.name || ""}-${report?.description || ""}`
      );

      const mergedCarePlans = mergeUniqueById(
        [...ensureArray(existing.carePlans), ...ensureArray(importedCarePlans)],
        (cp) => `${cp?.createdAt || cp?.date || ""}-${cp?.title || cp?.name || ""}-${cp?.description || ""}`
      );

      map.set(
        key,
        normalizePatientPreserve({
          ...mergeNonEmptyFields(existing, imp),
          idNumber: key,
          history: mergedHistory,
          reports: mergedReports,
          carePlans: mergedCarePlans,
        })
      );
    } else {
      map.set(
        key,
        normalizePatientPreserve({
          ...imp,
          idNumber: key,
          history: ensureArray(importedHistory),
          reports: ensureArray(importedReports),
          carePlans: ensureArray(importedCarePlans),
        })
      );
    }
  });

  return Array.from(map.values()).map(normalizePatientPreserve);
}

function cleanUpdate(obj) {
  const cleaned = {};
  const allowEmptyStringKeys = new Set(["dob", "street", "city", "zipCode"]);

  for (const [key, value] of Object.entries(obj || {})) {
    if (value === undefined || value === null) continue;

    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed === "" && !allowEmptyStringKeys.has(key)) continue;
      cleaned[key] = trimmed;
      continue;
    }

    if ((key === "history" || key === "reports" || key === "carePlans") && Array.isArray(value) && value.length === 0) {
      continue;
    }

    cleaned[key] = value;
  }

  return cleaned;
}


export { safeUuid, normalizePatientPreserve, mergePatients, cleanUpdate, sameSnapshot };
