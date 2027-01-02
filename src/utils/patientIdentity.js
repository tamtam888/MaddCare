import { ensureArray } from "./fhirPatient.js";
import { currentPilotIdentity, syntheticAuth, isPilotLoggedIn } from "../lib/pilotSession.js";

// ── Identity helpers ──────────────────────────────────────────────────────────
// Browser flags are accepted only in synthetic test fixtures.
function getCurrentIdentity() {
  if (!syntheticAuth) {
    const identity = currentPilotIdentity();
    return isPilotLoggedIn() && identity && identity.role !== "system_admin"
      ? { userId: identity.userId, therapistId: identity.therapistId, isAdmin: identity.isAdmin }
      : { therapistId: "", isAdmin: false };
  }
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
  if (!therapistId || therapistId === "local-therapist") return syntheticAuth ? list : [];
  return list.filter((p) => {
    const owner   = (p?.therapistId || "").trim();
    const allowed = ensureArray(p?.allowedTherapists).map((x) => String(x).trim());
    return owner === therapistId || allowed.includes(therapistId);
  });
}


// Include the verified Auth account as well as the therapist and clinical role.
// A reassigned therapist ID or a role change must not reopen an older cache.
function patientJournalKey(identity) {
  if (syntheticAuth) {
    return "patients_pending_v1:" + encodeURIComponent(identity.therapistId || "local") + ":" + (identity.isAdmin ? "admin" : "therapist");
  }
  if (identity?.role === "system_admin" || !identity?.userId || !identity.therapistId || identity.therapistId === "local-therapist") return null;
  return "patients_pending_v2:" + JSON.stringify([identity.userId, identity.therapistId, identity.isAdmin ? "admin" : "therapist"]);
}

export { getCurrentIdentity, filterPatientsByIdentity, patientJournalKey };
