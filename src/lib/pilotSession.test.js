// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
vi.mock("./supabase", () => ({ isSupabaseConfigured: true, supabase: {} }));

const profile = { national_id: "123456789", role: "therapist", active: true, full_name: "Synthetic therapist" };
const user = { id: "synthetic-auth-uid", is_anonymous: false, email_confirmed_at: "2026-01-01",
  app_metadata: { medicalcare_therapist_id: profile.national_id, medicalcare_role: "therapist", medicalcare_active: true },
  user_metadata: { medicalcare_role: "admin" } };
function session() { return { user: { id: user.id }, access_token: "synthetic-token", expires_at: Date.now()/1000 + 300 }; }
function clientFor(nextUser = user, nextProfile = profile) {
  const value = session();
  return { auth: {
    getSession: vi.fn().mockResolvedValue({ data: { session: value } }),
    getUser: vi.fn().mockResolvedValue({ data: { user: nextUser } }),
    signInWithPassword: vi.fn().mockResolvedValue({ error: null }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
  }, from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue({
    eq: vi.fn().mockReturnValue({ maybeSingle: vi.fn().mockResolvedValue({ data: nextProfile }) })
  }) }) };
}
let auth;
beforeEach(async () => {
  vi.stubEnv("MODE", "production");
  vi.resetModules();
  localStorage.clear();
  auth = await import("./pilotSession.js");
});
afterEach(() => { vi.unstubAllEnvs(); localStorage.clear(); });

describe("verified pilot authentication (synthetic)", () => {
  it("ignores a forged login flag and role", () => {
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_role", "admin");
    expect(auth.syntheticAuth).toBe(false);
    expect(auth.isPilotLoggedIn()).toBe(false);
    expect(() => auth.requirePilotIdentity()).toThrow("Verified");
  });
  it("uses server-verified user, claims and profile, never user_metadata", async () => {
    const client = clientFor();
    const result = await auth.verifyPilotSession(client);
    expect(client.auth.getUser).toHaveBeenCalledWith("synthetic-token");
    expect(result).toMatchObject({ therapistId: profile.national_id, role: "therapist", isAdmin: false });
    auth.activatePilotIdentity(result);
    expect(auth.isPilotLoggedIn()).toBe(true);
  });
  it.each([
    ["no trusted claims", { ...user, app_metadata: {} }, profile],
    ["anonymous account", { ...user, is_anonymous: true }, profile],
    ["unconfirmed email", { ...user, email_confirmed_at: null }, profile],
    ["inactive trusted claim", { ...user, app_metadata: { ...user.app_metadata, medicalcare_active: false } }, profile],
    ["inactive profile", user, { ...profile, active: false }],
    ["role mismatch", user, { ...profile, role: "admin" }],
    ["identity mismatch", user, { ...profile, national_id: "987654321" }],
    ["missing profile", user, null],
    ["different session user", { ...user, id: "other-user" }, profile]
  ])("rejects %s", async (_label, nextUser, nextProfile) => {
    expect(await auth.verifyPilotSession(clientFor(nextUser, nextProfile))).toBeNull();
  });
  it("accepts only an administrator-provisioned Medplum binding for the current role and request", async () => {
    const binding = {projectId:"project-a",membershipId:"membership-a",practitionerId:"practitioner-a",therapistId:profile.national_id,role:"therapist",requestId:"request-a"};
    const metadata = {...user.app_metadata,medicalcare_request_id:"request-a",medicalcare_medplum_binding:binding};
    const verified = await auth.verifyPilotSession(clientFor({...user,app_metadata:metadata}));
    expect(verified.medplumBinding).toMatchObject({projectId:"project-a",membershipId:"membership-a",practitionerId:"practitioner-a"});
    const forged = await auth.verifyPilotSession(clientFor({...user,user_metadata:{medicalcare_medplum_binding:binding}}));
    expect(forged.medplumBinding).toBeNull();
    const changed = await auth.verifyPilotSession(clientFor({...user,app_metadata:{...metadata,medicalcare_request_id:"request-b"}}));
    expect(changed.medplumBinding).toBeNull();
    auth.activatePilotIdentity(verified);
    const epoch = auth.currentPilotIdentityEpoch();
    auth.activatePilotIdentity({...verified,expiresAt:verified.expiresAt+1000});
    expect(auth.currentPilotIdentityEpoch()).toBe(epoch);
    auth.clearPilotIdentity();
    expect(auth.currentPilotIdentityEpoch()).toBeGreaterThan(epoch);
  });
  it("rejects the session when Auth verification fails", async () => {
    const client = clientFor();
    client.auth.getUser.mockResolvedValue({ error: new Error("Synthetic offline"), data: {} });
    expect(await auth.verifyPilotSession(client)).toBeNull();
    expect(client.from).not.toHaveBeenCalled();
  });
  it("rejects a changed token during validation", async () => {
    const client = clientFor();
    client.auth.getSession.mockResolvedValueOnce({ data: { session: session() } })
      .mockResolvedValueOnce({ data: { session: { ...session(), access_token: "different-token" } } });
    expect(await auth.verifyPilotSession(client)).toBeNull();
  });
  it("rejects expired sessions and locks on sign out even with forged browser flags", () => {
    expect(auth.identityFromVerifiedUser(user, { ...session(), expires_at: 1 }, profile)).toBeNull();
    auth.activatePilotIdentity(auth.identityFromVerifiedUser(user, session(), profile));
    expect(auth.isPilotLoggedIn()).toBe(true);
    auth.markPilotSignedOut();
    localStorage.setItem("mc_logged_in", "1");
    expect(auth.isPilotLoggedIn()).toBe(false);
    expect(auth.currentPilotIdentity()).toBeNull();
  });
  it("keeps password whitespace and rejects unprovisioned accounts", async () => {
    const client = clientFor(user, null);
    expect(await auth.signInPilot(" synthetic@example.invalid ", " pass ", client)).toBeNull();
    expect(client.auth.signInWithPassword).toHaveBeenCalledWith({ email: "synthetic@example.invalid", password: " pass " });
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});
