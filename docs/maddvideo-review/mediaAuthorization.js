// REVIEW CANDIDATE ONLY, server-side. Not wired to any deployed route.
// Authorization uses MedicalCare Auth and user-scoped RLS, never the
// separate media storage project's privileged key.
const PILOT_REF = "izuowmxsmpaxodookqib";
const deny = status => ({ ok: false, status });

export function createMediaAuthorizer({ createClient, authUrl, publishableKey, reviewedRls = false } = {}) {
  return async ({ authorization, patientId, operation, requireCurrentConsent = false } = {}) => {
    // Explicit rollout gate. Do not enable against the legacy permissive RLS.
    if (reviewedRls !== true || typeof createClient !== "function" ||
        authUrl !== `https://${PILOT_REF}.supabase.co` ||
        typeof publishableKey !== "string" || !publishableKey.startsWith("sb_publishable_")) {
      return deny(503);
    }
    // Credentials may arrive only via the Authorization header, not via URL.
    const token = typeof authorization === "string" &&
      /^Bearer ([A-Za-z0-9_.-]{20,8192})$/i.exec(authorization)?.[1];
    if (!token) return deny(401);
    if (typeof patientId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(patientId)) return deny(400);

    if (!["list", "play", "capture", "upload"].includes(operation)) return deny(400);

    try {
      const client = createClient(authUrl, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      const { data: verified, error: authError } = await client.auth.getUser(token);
      const user = verified?.user;
      if (authError || !user?.id || !user.email_confirmed_at || user.is_anonymous !== false) return deny(401);

      const metadata = user.app_metadata;
      const therapistId = metadata?.medicalcare_therapist_id;
      const role = metadata?.medicalcare_role;
      if (typeof therapistId !== "string" || !/^\d{9}$/.test(therapistId) ||
          !["therapist", "admin"].includes(role) || metadata?.medicalcare_active !== true) return deny(403);

      // Both the current trusted profile and claims must agree. The reviewed
      // RLS helper also checks current account state and session validity.
      const { data: profile, error: profileError } = await client.from("profiles")
        .select("national_id,role,active").eq("national_id", therapistId).maybeSingle();
      if (profileError || !profile || profile.national_id !== therapistId ||
          profile.role !== role || profile.active !== true) return deny(403);

      // A scoped SELECT denies inaccessible or missing records identically.
      // Defense in depth: also check authoritative row ownership/sharing,
      // never caller-provided tid, role, name, or activePatients values.
      const { data: patient, error: patientError } = await client.from("mc_patients")
        .select("id_number,therapist_id,allowed_therapists,video_consent:data->videoConsentGiven,video_consent_date:data->>videoConsentDate").eq("id_number", patientId).maybeSingle();
      if (patientError || !patient || patient.id_number !== patientId) return deny(403);
      if (role !== "admin" && patient.therapist_id !== therapistId &&
          !(Array.isArray(patient.allowed_therapists) && patient.allowed_therapists.includes(therapistId))) return deny(403);

      // Recording and new uploads require current, recorded consent.
      // Historical read access is a separate retention-policy decision.
      if ((["capture", "upload"].includes(operation) || requireCurrentConsent === true) &&
          (patient.video_consent !== true ||
           typeof patient.video_consent_date !== "string" ||
           !Number.isFinite(Date.parse(patient.video_consent_date)) ||
           Date.parse(patient.video_consent_date) > Date.now())) return deny(403);

      return { ok: true, patientId, actor: { userId: user.id, therapistId, role } };
    } catch {
      // No token, patient content, query or upstream error details in responses.
      return deny(503);
    }
  };
}
