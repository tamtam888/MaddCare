import { supabase } from "../lib/supabase";
import { ensureArray, trimId } from "./fhirPatient.js";
import { normalizePatientPreserve } from "./patientModel.js";

const SUPABASE_TABLE = "mc_patients";

async function loadPatientsFromSupabase(therapistId, isAdmin) {
  let query = supabase
    .from(SUPABASE_TABLE)
    .select("id_number,data,updated_at")
    .order("updated_at", { ascending: false });

  // Admins see all patients; therapists see only their own.
  // "local-therapist" is the offline default — skip filtering so offline
  // installs still function without a real therapist ID.
  if (!isAdmin && therapistId && therapistId !== "local-therapist") {
    query = query.or(
      `therapist_id.eq.${therapistId},allowed_therapists.cs.{${therapistId}}`
    );
  }

  const { data, error } = await query;

  if (error) throw error;

  return ensureArray(data)
    .map((row) => row?.data)
    .filter(Boolean)
    .map((p) => normalizePatientPreserve(p));
}

async function upsertPatientToSupabase(patient) {
  const idNumber = trimId(patient?.idNumber);
  if (!idNumber) return;

  const payload = {
    id_number: idNumber,
    data: normalizePatientPreserve({ ...patient, idNumber }),
    therapist_id: patient.therapistId || null,
    allowed_therapists: ensureArray(patient.allowedTherapists),
    updated_at: new Date().toISOString(),
  };

  const { error } = await supabase.from(SUPABASE_TABLE).upsert(payload, { onConflict: "id_number" });
  if (error) throw error;
}

async function deletePatientFromSupabase(idNumber, therapistId, isAdmin) {
  const id = trimId(idNumber);
  if (!id) return;

  let query = supabase.from(SUPABASE_TABLE).delete().eq("id_number", id);

  // Non-admin: add therapist_id guard so a therapist cannot delete another
  // therapist's patient even via a direct API call.
  if (!isAdmin && therapistId && therapistId !== "local-therapist") {
    query = query.eq("therapist_id", therapistId);
  }

  const { data, error } = await query.select("id_number");
  if (error) throw error;
  if (!Array.isArray(data) || data.length !== 1 || trimId(data[0]?.id_number) !== id) {
    throw new Error("Cloud deletion was not confirmed for the requested patient");
  }
}


export { loadPatientsFromSupabase, upsertPatientToSupabase, deletePatientFromSupabase };

export async function upsertPatientBatch(batch) {
  const payload = batch.map((p) => ({
    id_number: trimId(p.idNumber),
    data: p,
    therapist_id: p.therapistId || null,
    allowed_therapists: ensureArray(p.allowedTherapists),
    updated_at: new Date().toISOString(),
  }));
  const { error } = await supabase.from(SUPABASE_TABLE).upsert(payload, { onConflict: "id_number" });
  if (error) throw error;
}
