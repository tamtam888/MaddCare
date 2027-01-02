import assert from "node:assert/strict";
import { test } from "node:test";
import { createAiAuthorization, requireAiAuthorization, runRecheckedAi, sendAiAuthorizationFailure } from "./aiAuthorization.js";

const id = "12345678-1234-1234-1234-123456789abc";
const other = "abcdef12-1234-1234-1234-123456789abc";
const origin = "https://synthetic-project.supabase.co";
const t = 1800000000;
const metadata = { medicalcare_role: "therapist", medicalcare_therapist_id: "900000001", medicalcare_active: true };
function fixture() {
  let state = "active", time = t, quotaCalls = 0, providerCalls = 0;
  const bearer = "Bearer e30." + Buffer.from(JSON.stringify({
    iss: origin + "/auth/v1", aud: "authenticated", role: "authenticated", sub: id,
    session_id: other, is_anonymous: false, iat: t - 10, exp: t + 60, app_metadata: metadata,
  })).toString("base64url") + ".synthetic";
  const authorize = createAiAuthorization({ supabaseUrl: origin, publicKey: "sb_publishable_synthetic",
    now: () => time, fetchImpl: async (url, options) => {
      assert.equal(options.headers.Authorization, bearer);
      assert.equal(options.cache, "no-store");
      if (state === "outage") throw Error("synthetic outage");
      if (state === "invalid-token") return { ok: false, status: 401 };
      return { ok: true, json: async () => url.endsWith("/user")
        ? { id, is_anonymous: false, email_confirmed_at: "synthetic",
          app_metadata: state === "disabled" ? { ...metadata, medicalcare_active: false } : metadata }
        : state === "revoked-session" ? [] : [{ national_id: "900000001", role: "therapist", active: true }] };
    } });
  const req = { get: () => bearer }, headers = {};
  let failure;
  const res = { setHeader(k, v) { headers[k] = v; }, status(status) { failure = { status }; return this; },
    json(body) { failure.body = body; } };
  const gate = requireAiAuthorization(authorize, () => { quotaCalls++; return { status: 200 }; });
  return {
    async admit() { let admitted = false; await gate(req, res, () => { admitted = true; }); assert.equal(admitted, true); },
    setState(next) { state = next; },
    expire() { time = t + 60; },
    async run(during = () => {}) {
      return runRecheckedAi({ authorize, authorization: req.get("authorization"), expectedUserId: req.aiVerifiedUserId,
        invoke: async () => { providerCalls++; await during(); return "synthetic result"; } });
    },
    counts: () => [quotaCalls, providerCalls],
    deny(status) { sendAiAuthorizationFailure(res, status); return { ...failure, headers }; },
  };
}
test("valid account gets result with only one admission quota charge", async () => {
  const f = fixture(); await f.admit();
  assert.deepEqual(await f.run(), { status: 200, value: "synthetic result" });
  assert.deepEqual(f.counts(), [1, 1]);
});
for (const [state, status] of [["revoked-session", 403], ["disabled", 403], ["invalid-token", 401], ["outage", 503]]) {
  test(state + " before provider blocks all outbound clinical content", async () => {
    const f = fixture(); await f.admit(); f.setState(state);
    assert.deepEqual(await f.run(), { status });
    assert.deepEqual(f.counts(), [1, 0]);
  });
  test(state + " during provider work suppresses its result", async () => {
    const f = fixture(); await f.admit();
    assert.deepEqual(await f.run(() => f.setState(state)), { status });
    assert.deepEqual(f.counts(), [1, 1]);
    const failure = f.deny(status);
    assert.equal(failure.status, status);
    assert.equal(failure.headers["Cache-Control"], "no-store");
    assert.deepEqual(failure.body, { error: status === 401 ? "AUTH_REQUIRED" : status === 403 ? "CLINICAL_ACCESS_REQUIRED" : "AUTH_UNAVAILABLE" });
  });
}
test("token expiry while provider is in flight suppresses result", async () => {
  const f = fixture(); await f.admit();
  assert.deepEqual(await f.run(() => f.expire()), { status: 401 });
});
test("changed or missing admitted identity fails closed", async () => {
  for (const [expectedUserId, status] of [[id, 403], [undefined, 503]]) {
    assert.deepEqual(await runRecheckedAi({ authorize: async () => ({ status: 200, userId: other }),
      authorization: "Bearer synthetic", expectedUserId, invoke: () => assert.fail("provider called") }), { status });
  }
});

test("disconnected request never invokes provider after pending authorization", async () => {
  const controller = new AbortController();
  const result = await runRecheckedAi({ authorize: async () => {
    controller.abort();
    return { status: 200, userId: id };
  }, expectedUserId: id, signal: controller.signal,
    invoke: () => assert.fail("Disconnected request reached provider") });
  assert.deepEqual(result, { status: 499 });
});

test("disconnect during provider work suppresses result and further authorization", async () => {
  const controller = new AbortController();
  let checks = 0;
  const result = await runRecheckedAi({
    authorize: async () => { checks++; return { status: 200, userId: id }; },
    expectedUserId: id, signal: controller.signal,
    invoke: async () => { controller.abort(); return "Synthetic result"; },
  });
  assert.deepEqual(result, { status: 499 });
  assert.equal(checks, 1);
});
