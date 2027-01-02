// No real Auth, AI, network, database, or clinical data. Tests the exact gate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAiRateLimiter } from "./aiRateLimit.js";
import { createAiAuthorization, requireAiAuthorization } from "./aiAuthorization.js";
const a = "12345678-1234-1234-1234-123456789abc";
const b = "abcdef12-1234-1234-1234-123456789abc";

test("rolling account quota isolates accounts and releases capacity at expiry", () => {
  let time = 1000;
  const check = createAiRateLimiter({ limit: 2, windowMs: 60000, now: () => time });
  assert.equal(check(a).status, 200);
  time += 1000;
  assert.equal(check(a).status, 200);
  assert.deepEqual(check(a), { status: 429, retryAfter: 59 });
  assert.equal(check(b).status, 200);
  time = 61000;
  assert.equal(check(a).status, 200);
  assert.deepEqual(check(a), { status: 429, retryAfter: 1 });
});

test("bounded state fails closed without evicting active quota", () => {
  let time = 1000;
  const check = createAiRateLimiter({ limit: 1, maxAccounts: 1, windowMs: 1000, now: () => time });
  assert.equal(check("unverified").status, 503);
  assert.equal(check(a).status, 200);
  assert.equal(check(b).status, 503);
  assert.equal(check(a).status, 429);
  time = 2000;
  assert.equal(check(b).status, 200);
});

test("verified account identity survives token refresh; denial does not reach clinical parser", async () => {
  const origin = "https://synthetic-project.supabase.co";
  const t = 1800000000;
  const metadata = { medicalcare_role: "therapist", medicalcare_therapist_id: "900000001", medicalcare_active: true };
  const token = sessionId => "Bearer e30." + Buffer.from(JSON.stringify({
    iss: origin + "/auth/v1", aud: "authenticated", role: "authenticated",
    sub: a, session_id: sessionId, is_anonymous: false, iat: t - 30,
    exp: t + 300, app_metadata: metadata,
  })).toString("base64url") + ".synthetic";
  const seen = [];
  const authorize = createAiAuthorization({
    supabaseUrl: origin, publicKey: "sb_publishable_synthetic", now: () => t,
    fetchImpl: async (url, options) => {
      seen.push(url);
      assert.equal(options.redirect, "error");
      return { ok: true, json: async () => url.endsWith("/user")
        ? { id: a, is_anonymous: false, email_confirmed_at: "synthetic", app_metadata: metadata }
        : [{ national_id: "900000001", role: "therapist", active: true }] };
    },
  });
  const check = createAiRateLimiter({ limit: 1, now: () => 1000 });
  const gate = requireAiAuthorization(authorize, check);
  let downstream = 0;
  async function run(header) {
    const headers = {};
    const result = { headers, status: 200 };
    const res = {
      setHeader(key, value) { headers[key] = value; },
      status(value) { result.status = value; return this; },
      json(body) { result.body = body; },
    };
    await gate({ get: () => header }, res, () => { downstream++; });
    return result;
  }
  assert.equal((await run(undefined)).status, 401);
  assert.equal(seen.length, 0);
  assert.equal((await run(token(a))).status, 200);
  const rejected = await run(token(b));
  assert.equal(rejected.status, 429);
  assert.equal(rejected.headers["Retry-After"], "60");
  assert.equal(rejected.headers["Cache-Control"], "no-store");
  assert.deepEqual(rejected.body, { error: "AI_RATE_LIMITED" });
  assert.equal(downstream, 1);
  assert.equal(seen.length, 4);
});

test("missing verified identity and limiter failure block downstream", async () => {
  for (const gate of [
    requireAiAuthorization(async () => ({ status: 200 }), createAiRateLimiter()),
    requireAiAuthorization(async () => ({ status: 200, userId: a }), () => { throw new Error("synthetic"); }),
  ]) {
    let status, body;
    await gate({ get: () => "Bearer synthetic" }, {
      setHeader() {}, status(value) { status = value; return this; }, json(value) { body = value; },
    }, () => assert.fail("protected operation reached"));
    assert.equal(status, 503);
    assert.deepEqual(body, { error: "AUTH_UNAVAILABLE" });
  }
});

test("default quota allows thirty admissions and denies the next", () => {
  const check = createAiRateLimiter({ now: () => 1000 });
  for (let i = 0; i < 30; i++) assert.equal(check(a).status, 200);
  assert.deepEqual(check(a), { status: 429, retryAfter: 60 });
  assert.equal(check(b).status, 200);
});
