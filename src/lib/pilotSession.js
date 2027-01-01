import { supabase, isSupabaseConfigured } from "./supabase";
import { permitsSyntheticAuth } from "./syntheticAuthPolicy.js";

// Synthetic fixtures are available only in a dedicated build mode without
// configured clinical services. The ordinary production build fails closed.
export const syntheticAuth = permitsSyntheticAuth({
  mode: import.meta.env.MODE,
  isSupabaseConfigured,
  hostname: typeof window === "undefined" ? "" : window.location.hostname,
});
const SIGNED_OUT_KEY = "mc_pilot_signed_out";
const DISPLAY_KEYS = ["mc_logged_in", "mc_role", "mc_therapistId", "mc_therapistName",
  "mc_display_name", "mc_user_full_name", "mc_user_name", "mc_full_name", "mc_adminTherapistFilter"];
let verifiedIdentity = null;
let identityEpoch = 0;
const identityScope = identity => identity ? JSON.stringify([
  identity.userId, identity.therapistId, identity.role, identity.medplumBinding ?? null,
]) : null;

export function currentPilotIdentityEpoch() { return identityEpoch; }

export function currentPilotIdentity() {
  return verifiedIdentity && verifiedIdentity.expiresAt > Date.now() ? verifiedIdentity : null;
}

export function clearPilotIdentity() {
  identityEpoch++;
  verifiedIdentity = null;
}

export function activatePilotIdentity(identity) {
  if (identityScope(identity) !== identityScope(verifiedIdentity)) identityEpoch++;
  verifiedIdentity = identity;
}

export function clearLegacyIdentity() {
  try { for (const key of DISPLAY_KEYS) localStorage.removeItem(key); } catch { /* no clinical data is removed */ }
}

export function hasSignedOut() {
  try { return localStorage.getItem(SIGNED_OUT_KEY) === "1"; } catch { return true; }
}

export function markPilotSignedOut() {
  clearPilotIdentity();
  clearLegacyIdentity();
  try { localStorage.setItem(SIGNED_OUT_KEY, "1"); } catch { /* memory remains locked */ }
  window.dispatchEvent(new Event("mc-pilot-locked"));
}

// Never use user_metadata or browser role flags. These app_metadata claims
// must be provisioned by a trusted administrator, not by a client sign-up.
export function identityFromVerifiedUser(user, session, profile) {
  const metadata = user?.app_metadata;
  const therapistId = metadata?.medicalcare_therapist_id;
  const role = metadata?.medicalcare_role;
  const expiresAt = Number(session?.expires_at) * 1000;
  if (!user?.id || user.id !== session?.user?.id || user.is_anonymous !== false ||
      !user.email_confirmed_at || !/^\d{9}$/.test(String(therapistId ?? "")) ||
      typeof therapistId !== "string" || !["therapist", "admin", "system_admin"].includes(role) ||
      metadata?.medicalcare_active !== true || profile?.active !== true ||
      profile?.national_id !== therapistId || profile?.role !== role ||
      !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  // Optional Medplum binding is accepted only from administrator-managed
  // app_metadata on the verified Auth user. Never infer IDs from names.
  const binding = metadata.medicalcare_medplum_binding;
  const fhirId = value => typeof value === "string" && /^[A-Za-z0-9.-]{1,64}$/.test(value);
  const medplumBinding = binding && role !== "system_admin" &&
    binding.therapistId === therapistId && binding.role === role &&
    typeof metadata.medicalcare_request_id === "string" && metadata.medicalcare_request_id.length > 0 &&
    binding.requestId === metadata.medicalcare_request_id &&
    fhirId(binding.projectId) && fhirId(binding.membershipId) && fhirId(binding.practitionerId)
    ? Object.freeze({ projectId: binding.projectId, membershipId: binding.membershipId,
        practitionerId: binding.practitionerId, requestId: binding.requestId }) : null;
  return Object.freeze({ userId: user.id, therapistId, role, isAdmin: role === "admin", medplumBinding,
    displayName: typeof profile.full_name === "string" ? profile.full_name : "",
    expiresAt });
}

// getSession provides the SDK token and expiry, NOT proof of identity.
// getUser(token) validates the token with Auth; the active profile must agree
// with administrator-provisioned claims. No password or profile cache fallback.
export async function verifyPilotSession(client = supabase) {
  const { data, error } = await client.auth.getSession();
  const session = data?.session;
  if (error || !session?.access_token) return null;
  const { data: verified, error: authError } = await client.auth.getUser(session.access_token);
  const user = verified?.user;
  const id = user?.app_metadata?.medicalcare_therapist_id;
  if (authError || !user?.id || typeof id !== "string" || !/^\d{9}$/.test(id)) return null;
  const { data: profile, error: profileError } = await client.from("profiles")
    .select("national_id,full_name,active,role").eq("national_id", id).maybeSingle();
  if (profileError) return null;
  const { data: latest, error: latestError } = await client.auth.getSession();
  if (latestError || latest?.session?.access_token !== session.access_token ||
      latest?.session?.user?.id !== user.id) return null;
  return identityFromVerifiedUser(user, session, profile);
}

export async function signInPilot(email, password, client = supabase) {
  if (!isSupabaseConfigured && client === supabase) return null;
  const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
  if (error) return null;
  const identity = await verifyPilotSession(client);
  if (!identity) {
    markPilotSignedOut();
    await client.auth.signOut({ scope: "local" });
    return null;
  }
  try { localStorage.removeItem(SIGNED_OUT_KEY); } catch { return null; }
  return identity;
}

export async function signOutPilot() {
  // Lock immediately, even if the network cannot revoke the token.
  markPilotSignedOut();
  if (isSupabaseConfigured) await supabase.auth.signOut({ scope: "local" });
}

export function isPilotLoggedIn() {
  if (syntheticAuth) {
    try { return localStorage.getItem("mc_logged_in") === "1"; } catch { return false; }
  }
  return Boolean(currentPilotIdentity()) && !hasSignedOut();
}

export function requirePilotIdentity() {
  const identity = currentPilotIdentity();
  if (!identity || hasSignedOut()) throw new Error("Verified pilot session required");
  return identity;
}

// Directory-only administrators are authenticated but never clinical actors.
export function requireClinicalPilotIdentity() {
  const identity = requirePilotIdentity();
  if (!["therapist", "admin"].includes(identity.role)) throw new Error("Verified clinical session required");
  return identity;
}
