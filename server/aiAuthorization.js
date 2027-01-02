// AI proxy authorization. No database writes or service-role key. Patient scope stays in the application proxy.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ID = /^\d{9}$/;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const roles = new Set(["therapist", "admin"]);
export function validAiPatientScope(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{3,80}$/.test(value);
}
function decode(token) {
  if (typeof token !== "string" || token.length > 16384 || !JWT.test(token)) return null;
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return claims && typeof claims === "object" && !Array.isArray(claims) ? claims : null;
  } catch { return null; }
}
function clinicalMetadata(value) {
  if (!value || !roles.has(value.medicalcare_role) ||
      typeof value.medicalcare_therapist_id !== "string" || !ID.test(value.medicalcare_therapist_id) ||
      value.medicalcare_active !== true) return null;
  return { role: value.medicalcare_role, nationalId: value.medicalcare_therapist_id };
}
function sameMetadata(a, b) {
  return a && b && a.role === b.role && a.nationalId === b.nationalId;
}
function publicKeyAllowed(key) {
  return typeof key === "string" && (key.startsWith("sb_publishable_") || decode(key)?.role === "anon");
}

export function createAiAuthorization({ supabaseUrl, publicKey, fetchImpl = globalThis.fetch,
  now = () => Math.floor(Date.now() / 1000), requirePatientScope = false } = {}) {
  // Only the configured hosted project is trusted. Never follow redirects
  // with a caller's bearer token or use a service-role key for the profile read.
  const origin = typeof supabaseUrl === "string" &&
    /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(supabaseUrl) ? supabaseUrl.replace(/\/$/, "") : null;
  const configured = Boolean(origin && publicKeyAllowed(publicKey) && typeof fetchImpl === "function");
  const issuer = origin && origin + "/auth/v1";
  return async function authorize(authorization, patientScope) {
    if (!configured) return { status: 503 };
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return { status: 401 };
    const token = authorization.slice(7);
    const claims = decode(token);
    const t = now();
    if (!claims || claims.iss !== issuer || claims.role !== "authenticated" ||
        !(claims.aud === "authenticated" || (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === "authenticated")) ||
        claims.is_anonymous !== false || !UUID.test(String(claims.sub ?? "")) ||
        !UUID.test(String(claims.session_id ?? "")) || !Number.isSafeInteger(claims.exp) || claims.exp <= t ||
        !Number.isSafeInteger(claims.iat) || claims.iat > t ||
        (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > t))) return { status: 401 };
    const claimed = clinicalMetadata(claims.app_metadata);
    if (!claimed || (requirePatientScope && !validAiPatientScope(patientScope))) return { status: 403 };
    const get = url => fetchImpl(url, {
      method: "GET", headers: { apikey: publicKey, Authorization: authorization, Accept: "application/json" },
      redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    });
    try {
      // Decoding is only an early rejection filter. Supabase Auth must validate
      // the exact JWT, and its current app_metadata must match the token.
      const userResponse = await get(issuer + "/user");
      if (!userResponse.ok) return { status: [401, 403].includes(userResponse.status) ? 401 : 503 };
      const user = await userResponse.json();
      const trusted = clinicalMetadata(user?.app_metadata);
      if (user?.id !== claims.sub || user.is_anonymous !== false || !user.email_confirmed_at ||
          !sameMetadata(claimed, trusted)) return { status: 403 };
      const profileUrl = new URL(origin + "/rest/v1/profiles");
      profileUrl.searchParams.set("select", "national_id,role,active");
      profileUrl.searchParams.set("national_id", "eq." + trusted.nationalId);
      profileUrl.searchParams.set("limit", "2");
      // Use the caller's JWT so the existing RLS policies apply.
      const profileResponse = await get(profileUrl.href);
      if (!profileResponse.ok) return { status: [401, 403].includes(profileResponse.status) ? 403 : 503 };
      const profiles = await profileResponse.json();
      if (!Array.isArray(profiles) || profiles.length !== 1 || profiles[0]?.active !== true ||
          profiles[0].national_id !== trusted.nationalId || profiles[0].role !== trusted.role) return { status: 403 };
      if (requirePatientScope) {
        // Fetch only identity and access columns, no clinical JSON; apply current RLS
        // and independently check ownership/shared access using trusted profile.
        const patientUrl = new URL(origin + "/rest/v1/mc_patients");
        patientUrl.searchParams.set("select", "id_number,therapist_id,allowed_therapists");
        patientUrl.searchParams.set("id_number", "eq." + patientScope);
        patientUrl.searchParams.set("limit", "2");
        const patientResponse = await get(patientUrl.href);
        if (!patientResponse.ok) return { status: [401, 403].includes(patientResponse.status) ? 403 : 503 };
        const patients = await patientResponse.json();
        if (!Array.isArray(patients) || patients.length !== 1 || patients[0]?.id_number !== patientScope) return { status: 403 };
        const patient = patients[0];
        if (trusted.role !== "admin" && patient.therapist_id !== trusted.nationalId &&
          !(Array.isArray(patient.allowed_therapists) && patient.allowed_therapists.includes(trusted.nationalId))) return { status: 403 };
      }
      if (claims.exp <= now()) return { status: 401 };
      return { status: 200, userId: user.id };
    } catch {
      return { status: 503 };
    }
  };
}

export function requireAiAuthorization(authorize, checkRateLimit) {
  return async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    let status;
    try {
      const patientScope = req.get("x-medicalcare-patient");
      const result = await authorize(req.get("authorization"), patientScope);
      status = result.status;
      if (status === 200 && !UUID.test(String(result.userId ?? ""))) status = 503;
      if (status === 200 && checkRateLimit) {
        const rate = checkRateLimit(result.userId);
        if (rate.status === 429) {
          res.setHeader("Retry-After", String(rate.retryAfter));
          return res.status(429).json({ error: "AI_RATE_LIMITED" });
        }
        if (rate.status !== 200) status = 503;
      }
      if (status === 200) {
        req.aiVerifiedUserId = result.userId;
        req.aiPatientScope = patientScope;
      }
    } catch { status = 503; }
    if (status === 200) return next();
    return sendAiAuthorizationFailure(res, status);
  };
}

export function sendAiAuthorizationFailure(res, status) {
  res.setHeader("Cache-Control", "no-store");
  const code = status === 401 ? "AUTH_REQUIRED" : status === 403 ? "CLINICAL_ACCESS_REQUIRED" : "AUTH_UNAVAILABLE";
  return res.status(status === 401 || status === 403 ? status : 503).json({ error: code });
}

// Revalidate the original, admitted account at both provider boundaries. Do not
// debit the quota again, cache authorization, or expose an unauthorized result.
export async function runRecheckedAi({ authorize, authorization, expectedUserId, patientScope, invoke, signal }) {
  async function check() {
    if (!UUID.test(String(expectedUserId ?? ""))) return 503;
    try {
      const result = await authorize(authorization, patientScope);
      if (result.status === 401 || result.status === 403) return result.status;
      if (result.status !== 200) return 503;
      return result.userId === expectedUserId ? 200 : 403;
    } catch { return 503; }
  }
  if (signal?.aborted) return { status: 499 };
  const before = await check();
  if (signal?.aborted) return { status: 499 };
  if (before !== 200) return { status: before };
  const value = await invoke();
  if (signal?.aborted) return { status: 499 };
  const after = await check();
  if (signal?.aborted) return { status: 499 };
  return after === 200 ? { status: 200, value } : { status: after };
}
