import { expect, it } from "vitest";
import { createAiAuthorization, runRecheckedAi, requireAiAuthorization } from "./aiAuthorization.js";

const origin = "https://synthetic-project.supabase.co";
const userId = "12345678-1234-1234-1234-123456789abc";
const scope = "synthetic-patient";
const t = 1800000000;
function fixture(role = "therapist") {
  const nationalId = "900000001";
  const metadata = { medicalcare_role: role, medicalcare_therapist_id: nationalId, medicalcare_active: true };
  const bearer = "Bearer e30." + Buffer.from(JSON.stringify({ iss: origin + "/auth/v1", aud: "authenticated",
    role: "authenticated", sub: userId, session_id: "abcdef12-1234-1234-1234-123456789abc",
    is_anonymous: false, iat: t - 30, exp: t + 300, app_metadata: metadata })).toString("base64url") + ".synthetic";
  let rows = [{ id_number: scope, therapist_id: nationalId, allowed_therapists: [] }];
  const seen = [];
  const authorize = createAiAuthorization({
    supabaseUrl: origin, publicKey: "sb_publishable_fixture", requirePatientScope: true, now: () => t,
    fetchImpl: async (url, options) => {
      const parsed = new URL(url);
      seen.push(parsed);
      expect(options.headers.Authorization).toBe(bearer);
      expect(options.redirect).toBe("error");
      if (parsed.pathname.endsWith("/user")) return { ok: true, json: async () => ({ id: userId, is_anonymous: false, email_confirmed_at: "fixture", app_metadata: metadata }) };
      if (parsed.pathname.endsWith("/profiles")) return { ok: true, json: async () => [{ national_id: nationalId, role, active: true }] };
      expect(parsed.pathname).toBe("/rest/v1/mc_patients");
      expect(parsed.searchParams.get("select")).toBe("id_number,therapist_id,allowed_therapists");
      expect(parsed.searchParams.get("id_number")).toBe("eq." + scope);
      return { ok: true, json: async () => rows };
    }
  });
  return { authorize, bearer, seen, setRows: value => { rows = value; } };
}
it("allows owned and explicitly shared patients, rejects unrelated, absent and ambiguous patient rows", async () => {
  const f = fixture();
  expect(await f.authorize(f.bearer, scope)).toEqual({ status: 200, userId });
  f.setRows([{ id_number: scope, therapist_id: "900000002", allowed_therapists: ["900000001"] }]);
  expect(await f.authorize(f.bearer, scope)).toEqual({ status: 200, userId });
  for (const rows of [[], [{ id_number: scope, therapist_id: "900000002", allowed_therapists: [] }], [{ id_number: "other-fixture", therapist_id: "900000001" }], [{ id_number: scope }, { id_number: scope }]]) {
    f.setRows(rows);
    expect(await f.authorize(f.bearer, scope)).toEqual({ status: 403 });
  }
});
it("rejects missing and malformed scope before network; permits only verified clinical admin", async () => {
  const f = fixture();
  for (const scope of [undefined, "", "abc,def", "abc?def"]) expect(await f.authorize(f.bearer, scope)).toEqual({ status: 403 });
  expect(f.seen).toHaveLength(0);
  const admin = fixture("admin");
  admin.setRows([{ id_number: scope, therapist_id: "900000002", allowed_therapists: [] }]);
  expect(await admin.authorize(admin.bearer, scope)).toEqual({ status: 200, userId });
  const directory = fixture("system_admin");
  expect(await directory.authorize(directory.bearer, scope)).toEqual({ status: 403 });
});
it("denies provider invocation after sharing revocation and suppresses an in-flight result", async () => {
  const f = fixture();
  const shared = [{ id_number: scope, therapist_id: "900000002", allowed_therapists: ["900000001"] }];
  const revoked = [{ id_number: scope, therapist_id: "900000002", allowed_therapists: [] }];
  const req = { get: key => key === "authorization" ? f.bearer : scope };
  f.setRows(shared);
  let admitted = false;
  await requireAiAuthorization(f.authorize)(req, { setHeader() {} }, () => { admitted = true; });
  expect(admitted).toBe(true);
  expect(req.aiPatientScope).toBe(scope);
  const run = invoke => runRecheckedAi({ authorize: f.authorize, authorization: f.bearer, expectedUserId: req.aiVerifiedUserId, patientScope: req.aiPatientScope, invoke });
  f.setRows(revoked);
  expect(await run(() => { throw new Error("unexpected call"); })).toEqual({ status: 403 });
  f.setRows(shared);
  expect(await run(() => { f.setRows(revoked); return "synthetic answer"; })).toEqual({ status: 403 });
});
