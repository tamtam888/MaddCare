import { supabase, isSupabaseConfigured } from "../lib/supabase";
import { requireClinicalPilotIdentity, syntheticAuth } from "../lib/pilotSession";
import { captureLocalMediaScope } from "./localMediaScope";

// Shared-patient media requires a fresh RLS-scoped membership read. Own
// local records retain the offline workflow. This is an app safeguard,
// not a replacement for Supabase policies or device/storage encryption.
export async function requirePatientMediaAccess(patient, client) {
  if (syntheticAuth) return;
  const scope = captureLocalMediaScope();
  const actor = requireClinicalPilotIdentity();
  const patientId = String(patient?.idNumber || "").trim();
  if (!patientId) throw new Error("Patient media access not verified");
  if (actor.isAdmin || patient?.therapistId === actor.therapistId) return;
  // Do not treat a previous local ACL or network failure as current sharing.
  if (!isSupabaseConfigured || globalThis.navigator?.onLine === false) {
    throw new Error("Patient media access not verified");
  }
  const { data, error } = await (client ?? supabase).from("mc_patients")
    .select("id_number,therapist_id,allowed_therapists").eq("id_number", patientId).maybeSingle();
  scope.assertCurrent();
  if (globalThis.navigator?.onLine === false || error || data?.id_number !== patientId ||
      (data.therapist_id !== actor.therapistId &&
        !(Array.isArray(data.allowed_therapists) && data.allowed_therapists.includes(actor.therapistId)))) {
    throw new Error("Patient media access not verified");
  }
}
