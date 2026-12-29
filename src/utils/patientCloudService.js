import { supabase } from "../lib/supabase";
import { currentPilotIdentityEpoch, requireClinicalPilotIdentity, syntheticAuth } from "../lib/pilotSession.js";
import { ensureArray, trimId } from "./fhirPatient.js";
import { normalizePatientPreserve, sameSnapshot } from "./patientModel.js";

const SUPABASE_TABLE = "mc_patients";

async function loadPatientsFromSupabase(therapistId, isAdmin) {
  if (!syntheticAuth) ({ therapistId, isAdmin } = requireClinicalPilotIdentity());
  // An incomplete response is not evidence that any patient disappeared.
  // Read every page in stable ID order and fail closed on an inconsistent count.
  const pageSize = 500;
  let expectedCount = null;
  const patients = [];
  const ids = new Set();
  for (let offset = 0; ; ) {
    let query = supabase.from(SUPABASE_TABLE)
      .select("id_number,data,updated_at", { count: "exact" })
      .order("id_number", { ascending: true });
    if (!isAdmin && therapistId && therapistId !== "local-therapist") {
      query = query.or(`therapist_id.eq.${therapistId},allowed_therapists.cs.{${therapistId}}`);
    }
    const { data, error, count } = await query.range(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!Array.isArray(data) || !Number.isSafeInteger(count) || count < 0 ||
        (expectedCount !== null && count !== expectedCount)) {
      throw new Error("Incomplete or inconsistent patient snapshot");
    }
    expectedCount = count;
    for (const row of data) {
      const id = trimId(row?.id_number);
      if (!id || !row?.data || trimId(row.data.idNumber) !== id || ids.has(id)) {
        throw new Error("Invalid or duplicate patient in cloud snapshot");
      }
      ids.add(id);
      patients.push(normalizePatientPreserve(row.data));
    }
    offset += data.length;
    if (offset === expectedCount) return patients;
    if (!data.length || offset > expectedCount) throw new Error("Incomplete patient snapshot");
  }
}

async function upsertPatientToSupabase(patient) {
  // Legacy single-record entry point: do not create a missing row implicitly.
  return upsertPatientBatch([patient]);
}

async function deletePatientFromSupabase(idNumber, therapistId, isAdmin) {
  if (!syntheticAuth) ({ therapistId, isAdmin } = requireClinicalPilotIdentity());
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

export async function upsertPatientBatch(batch, baselines = new Map()) {
  const epoch = syntheticAuth ? null : currentPilotIdentityEpoch();
  for (const p of batch) {
    if (!syntheticAuth) {
      const identity = requireClinicalPilotIdentity();
      if (currentPilotIdentityEpoch() !== epoch) throw new Error("Pilot identity changed during cloud write");
      if (!identity.isAdmin && p.therapistId !== identity.therapistId &&
          !ensureArray(p.allowedTherapists).includes(identity.therapistId)) {
        throw new Error("Patient is outside the verified account scope");
      }
    }
    const id = trimId(p.idNumber);
    if (!id) throw new Error("Missing patient ID for cloud write");
    const payload = {
      id_number: id,
      data: p,
      therapist_id: p.therapistId || null,
      allowed_therapists: ensureArray(p.allowedTherapists),
      updated_at: new Date().toISOString(),
    };
    // Only an explicitly new journal entry may insert. An update to a row
    // deleted after reconciliation must affect zero rows, never recreate it.
    const base = baselines.get(id);
    let query;
    const table = supabase.from(SUPABASE_TABLE);
    if (base === null) {
      query = table.insert(payload);
    } else if (base === undefined && syntheticAuth) {
      // Legacy isolated queue harness; a real patient write requires a baseline.
      query = table.update(payload).eq("id_number", id);
    } else {
      if (!base) throw new Error("Patient cloud baseline required");
      // Compare the durable edit baseline with the latest authorized server
      // record, then condition the write on the exact observed timestamp.
      // No clinical JSON is placed in URL filters.
      const { data: remote, error: readError } = await table
        .select("id_number,data,updated_at").eq("id_number", id).maybeSingle();
      if (readError) throw readError;
      if (!remote || trimId(remote.id_number) !== id || !remote.data ||
          !sameSnapshot(remote.data, base)) {
        throw new Error("Cloud patient changed; reconciliation required");
      }
      const previousTime = remote.updated_at === null ? null : Date.parse(remote.updated_at);
      if (remote.updated_at !== null && (typeof remote.updated_at !== "string" || !Number.isFinite(previousTime))) {
        throw new Error("Invalid cloud patient version");
      }
      // Ensure writes from this client advance the observed version even
      // if two writes occur within a single millisecond or clocks disagree.
      if (previousTime !== null) {
        payload.updated_at = new Date(Math.max(Date.now(), previousTime + 1)).toISOString();
      }
      if (!syntheticAuth) {
        requireClinicalPilotIdentity();
        if (currentPilotIdentityEpoch() !== epoch) throw new Error("Pilot identity changed during cloud write");
      }
      const update = supabase.from(SUPABASE_TABLE).update(payload).eq("id_number", id);
      query = remote.updated_at === null
        ? update.is("updated_at", null)
        : update.eq("updated_at", remote.updated_at);
    }
    const { data, error } = await query.select("id_number");
    if (error) throw error;
    if (!Array.isArray(data) || data.length !== 1 || trimId(data[0]?.id_number) !== id) {
      throw new Error("Cloud patient write was not confirmed");
    }
  }
}
