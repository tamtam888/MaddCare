import { describe, expect, it, vi } from "vitest";
import { createAiAuthorization, requireAiAuthorization } from "./aiAuthorization.js";

const origin = "https://synthetic-project.supabase.co";
const key = "sb_publishable_synthetic_fixture";
const userId = "12345678-1234-1234-1234-123456789abc";
const sessionId = "abcdef12-1234-1234-1234-123456789abc";
const t = 1800000000;
const metadata = { medicalcare_role: "therapist", medicalcare_therapist_id: "900000001", medicalcare_active: true };
const claims = { iss: origin + "/auth/v1", aud: "authenticated", role: "authenticated", sub: userId,
  session_id: sessionId, is_anonymous: false, iat: t - 30, exp: t + 300, app_metadata: metadata };
const user = { id: userId, is_anonymous: false, email_confirmed_at: "synthetic-confirmation", app_metadata: metadata };
const profiles = [{ national_id: metadata.medicalcare_therapist_id, role: "therapist", active: true }];
const bearer = (value = claims) => "Bearer e30." + Buffer.from(JSON.stringify(value)).toString("base64url") + ".synthetic";
const response = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
function fixture() {
  const fetchImpl = vi.fn().mockResolvedValueOnce(response(user)).mockResolvedValueOnce(response(profiles));
  const authorize = createAiAuthorization({ supabaseUrl: origin, publicKey: key, fetchImpl, now: () => t });
  return { fetchImpl, authorize };
}

describe("AI proxy fail-closed authorization (mocked transport)", () => {
  it("uses the exact verified token for Auth and the caller-scoped profile read", async () => {
    const { fetchImpl, authorize } = fixture();
    const header = bearer();
    expect(await authorize(header)).toEqual({ status: 200, userId });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[0][0]).toBe(origin + "/auth/v1/user");
    const profileUrl = new URL(fetchImpl.mock.calls[1][0]);
    expect(profileUrl.pathname).toBe("/rest/v1/profiles");
    expect(profileUrl.searchParams.get("national_id")).toBe("eq.900000001");
    for (const [, options] of fetchImpl.mock.calls) {
      expect(options).toMatchObject({ headers: { apikey: key, Authorization: header }, redirect: "error", cache: "no-store" });
      expect(options.body).toBeUndefined();
    }
  });

  it.each([
    ["no bearer", undefined, 401],
    ["malformed", "Bearer invalid", 401],
    ["expired", bearer({ ...claims, exp: t }), 401],
    ["foreign project", bearer({ ...claims, iss: "https://other.invalid/auth/v1" }), 401],
    ["anonymous", bearer({ ...claims, is_anonymous: true }), 401],
    ["directory-only admin", bearer({ ...claims, app_metadata: { ...metadata, medicalcare_role: "system_admin" } }), 403],
    ["user metadata only", bearer({ ...claims, app_metadata: {}, user_metadata: metadata }), 403],
    ["inactive claim", bearer({ ...claims, app_metadata: { ...metadata, medicalcare_active: false } }), 403],
  ])("rejects %s before network", async (_label, header, status) => {
    const { fetchImpl, authorize } = fixture();
    expect(await authorize(header)).toEqual({ status });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("permits a verified active clinical admin, not a directory-only admin", async () => {
    const { fetchImpl, authorize } = fixture();
    const admin = { ...metadata, medicalcare_role: "admin" };
    fetchImpl.mockReset()
      .mockResolvedValueOnce(response({ ...user, app_metadata: admin }))
      .mockResolvedValueOnce(response([{ ...profiles[0], role: "admin" }]));
    expect(await authorize(bearer({ ...claims, app_metadata: admin }))).toEqual({ status: 200, userId });
  });

  it("never trusts a forged token even if its decoded claims look valid", async () => {
    const { fetchImpl, authorize } = fixture();
    fetchImpl.mockReset().mockResolvedValueOnce(response({}, 401));
    expect(await authorize(bearer())).toEqual({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["role changed", { ...user, app_metadata: { ...metadata, medicalcare_role: "admin" } }],
    ["account disabled", { ...user, app_metadata: { ...metadata, medicalcare_active: false } }],
    ["different account", { ...user, id: sessionId }],
    ["unconfirmed email", { ...user, email_confirmed_at: null }],
  ])("denies a verified user with %s", async (_label, currentUser) => {
    const { fetchImpl, authorize } = fixture();
    fetchImpl.mockReset().mockResolvedValueOnce(response(currentUser));
    expect(await authorize(bearer())).toEqual({ status: 403 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["missing", []], ["inactive", [{ ...profiles[0], active: false }]],
    ["mismatched", [{ ...profiles[0], role: "admin" }]], ["ambiguous", [profiles[0], profiles[0]]],
  ])("denies a %s RLS profile", async (_label, rows) => {
      const { fetchImpl, authorize } = fixture();
      fetchImpl.mockReset().mockResolvedValueOnce(response(user)).mockResolvedValueOnce(response(rows));
      expect(await authorize(bearer())).toEqual({ status: 403 });
    },
  );

  it("fails closed on missing config, privileged key and network error", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("synthetic outage"));
    for (const options of [{}, { supabaseUrl: origin, publicKey: "sb_secret_synthetic" },
      { supabaseUrl: "https://other.invalid", publicKey: key }]) {
      const authorize = createAiAuthorization({ ...options, fetchImpl });
      expect(await authorize(bearer())).toEqual({ status: 503 });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    const authorize = createAiAuthorization({ supabaseUrl: origin, publicKey: key, fetchImpl, now: () => t });
    expect(await authorize(bearer())).toEqual({ status: 503 });
  });

  it("only invokes downstream processing on successful authorization and returns no-store for denials", async () => {
    for (const status of [401, 403, 503, 200]) {
      const next = vi.fn();
      const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
      const middleware = requireAiAuthorization(async () => ({ status, userId }));
      await middleware({ get: () => bearer() }, res, next);
      expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
      expect(next).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
      if (status !== 200) expect(res.status).toHaveBeenCalledWith(status);
    }
  });
});
