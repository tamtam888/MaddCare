import { ensureArray } from "./fhirPatient.js";

// ── Identity helpers ──────────────────────────────────────────────────────────
// Always read from localStorage — same source as useAuthContext and LoginPage.
function getCurrentIdentity() {
  try {
    const therapistId = (localStorage.getItem("mc_therapistId") || "").trim();
    const role        = (localStorage.getItem("mc_role") || "therapist").trim();
    return { therapistId, isAdmin: role === "admin" };
  } catch {
    return { therapistId: "", isAdmin: false };
  }
}

// Client-side mirror of the Supabase OR filter in loadPatientsFromSupabase.
// Used to filter IDB/localStorage data before it is shown or merged.
// "local-therapist" and empty string are offline/demo sentinels — pass through.
function filterPatientsByIdentity(list, therapistId, isAdmin) {
  if (isAdmin) return list;
  if (!therapistId || therapistId === "local-therapist") return list;
  return list.filter((p) => {
    const owner   = (p?.therapistId || "").trim();
    const allowed = ensureArray(p?.allowedTherapists).map((x) => String(x).trim());
    return owner === therapistId || allowed.includes(therapistId);
  });
}


export { getCurrentIdentity, filterPatientsByIdentity };
