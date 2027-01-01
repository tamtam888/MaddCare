import assert from "node:assert/strict";
import { test } from "node:test";
import { createHandoff } from "./handoff.js";
import { createHandoffHttp } from "./handoffHttp.js";
import { issueVideoHandoff, prepareVideoHandoffReceiver } from "./handoffClient.js";

const medicalOrigin = "https://medical.example.invalid";
const mediaOrigin = "https://video.example.invalid";
const apiOrigin = "https://api.example.invalid";
const patientId = "synthetic-patient";
const tokenA = "synthetic.accountA.signature", tokenB = "synthetic.accountB.signature";
const context = { patientId, mode: "intake", lang: "he" };
const actorA = { userId: "synthetic-A", therapistId: "100000001", role: "therapist" };
const actorB = { userId: "synthetic-B", therapistId: "100000002", role: "admin" };

function fixture(overrides = {}) {
  const records = new Map();
  const store = {
    insert: async row => { if (records.has(row.digest)) return false; records.set(row.digest, row); return true; },
    find: async digest => records.get(digest),
    consume: async (digest, row) => records.get(digest) === row && records.delete(digest),
  };
  let consent = true, authorizationCalls = 0;
  const service = createHandoff({
    enabled: true, destination: mediaOrigin + "/handoff", store,
    authorize: async ({ authorization, patientId: id, operation }) => {
      authorizationCalls++;
      const actor = authorization === "Bearer " + tokenA ? actorA : authorization === "Bearer " + tokenB ? actorB : null;
      return consent && actor && id === patientId && operation === "capture" ? { ok: true, patientId, actor } : { ok: false };
    },
  });
  const config = { service, apiOrigin, medicalOrigin, mediaOrigin, admit: async () => true, enabled: true };
  const handle = createHandoffHttp({ ...config, ...overrides });
  const call = (operation, { origin = operation === "issue" ? medicalOrigin : mediaOrigin, method = "POST",
    data = context, headers = {}, url = apiOrigin + "/api/handoff/" + operation,
    token = tokenA, clientKey = "trusted-gateway-test" } = {}) => handle(new Request(url, {
      method, headers: { Origin: origin, "Content-Type": "application/json", Authorization: "Bearer " + token, ...headers },
      ...(method === "POST" ? { body: typeof data === "string" ? data : JSON.stringify(data) } : {}),
    }), { clientKey });
  const options = (operation, actor = actorA, token = tokenA) => ({
    apiOrigin, mediaOrigin, getIdentity: () => actor, getEpoch: () => 1,
    getSession: async () => ({ data: { session: { user: { id: actor.userId }, access_token: token, expires_at: Math.floor(Date.now() / 1000) + 300 } } }),
    fetchImpl: async (url, init) => {
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.equal(init.cache, "no-store");
      assert.equal(init.referrerPolicy, "no-referrer");
      assert.equal(new URL(url).search, "");
      return handle(new Request(url, { ...init, headers: { ...init.headers, Origin: operation === "issue" ? medicalOrigin : mediaOrigin } }),
        { clientKey: "trusted-gateway-test" });
    },
  });
  return { service, handle, call, options, config, records, revoke: () => { consent = false; }, count: () => authorizationCalls };
}
function receiver(url, replaced) {
  return prepareVideoHandoffReceiver({ href: url, mediaOrigin, replace: path => replaced.push(path) });
}

test("synthetic HE/EN launch for all modes carries only a one-time fragment, then clears it", async () => {
  const f = fixture();
  for (const mode of ["intake", "progress", "exercise"]) for (const lang of ["he", "en"]) {
    const url = await issueVideoHandoff({ ...context, mode, lang, name: "synthetic-secret" }, f.options("issue"));
    assert.match(url, /^https:\/\/video\.example\.invalid\/handoff#code=[A-Za-z0-9_-]{43}$/);
    assert.doesNotMatch(url, /patient|account|secret/);
    const replaced = [];
    const inMemory = receiver(url, replaced);
    assert.deepEqual(replaced, ["/handoff"]);
    assert.deepEqual(await inMemory.redeem(f.options("redeem")), { patientId, mode, lang });
    await assert.rejects(inMemory.redeem(f.options("redeem")), /HANDOFF_RETRY_REQUIRED/);
    await assert.rejects(receiver(url, []).redeem(f.options("redeem")), /HANDOFF_RETRY_REQUIRED/);
  }
  assert.equal(f.records.size, 0);
});

test("only the correct browser origin and method may use each endpoint", async () => {
  const f = fixture();
  for (const [operation, input, expected] of [
    ["issue", { origin: mediaOrigin }, 403],
    ["redeem", { origin: medicalOrigin }, 403],
    ["issue", { method: "GET" }, 405],
    ["issue", { url: apiOrigin + "/api/handoff/issue?patient=synthetic" }, 404],
    ["issue", { url: "http://api.example.invalid/api/handoff/issue" }, 404],
    ["issue", { token: "invalid" }, 401],
  ]) {
    const result = await f.call(operation, input);
    assert.equal(result.status, expected);
    assert.equal(result.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await result.json(), { error: "HANDOFF_UNAVAILABLE" });
  }
  const preflight = await f.call("issue", { method: "OPTIONS", headers: {
    "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type",
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), medicalOrigin);
  assert.equal(preflight.headers.get("Access-Control-Allow-Credentials"), null);
  const forbidden = await f.call("redeem", { method: "OPTIONS", origin: "https://untrusted.example.invalid", headers: {
    "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization",
  } });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(f.count(), 0);
});

test("unexpected fields, invalid JSON, encoding and oversized bodies are rejected before authorization", async () => {
  const f = fixture();
  for (const [input, status] of [
    [{ data: { ...context, patientName: "synthetic-private", authorization: "forged" } }, 400],
    [{ data: "{broken" }, 400],
    [{ data: "x".repeat(2050) }, 413],
    [{ headers: { "Content-Type": "text/plain" } }, 415],
    [{ headers: { "Content-Encoding": "gzip" } }, 415],
    [{ data: { code: "synthetic", patientId } }, 400],
  ]) {
    const response = await f.call("issue", input);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: "HANDOFF_UNAVAILABLE" });
  }
  assert.equal(f.count(), 0);
  assert.equal(f.records.size, 0);
});

test("transport stays disabled without an explicitly configured admission gate", async () => {
  for (const [overrides, result] of [[{ enabled: false }, 503], [{ admit: undefined }, 503],
    [{ admit: async () => false }, 429], [{ admit: async () => { throw new Error("synthetic"); } }, 503]]) {
    const f = fixture(overrides);
    const r = await f.call("issue");
    assert.equal(r.status, result);
    assert.equal(f.count(), 0);
  }
  const f = fixture();
  assert.equal((await f.call("issue", { clientKey: null })).status, 503);
  assert.equal(f.count(), 0);
});

test("receiver must independently authenticate as original user and consent is rechecked", async () => {
  const f = fixture();
  const url = await issueVideoHandoff(context, f.options("issue"));
  await assert.rejects(receiver(url, []).redeem(f.options("redeem", actorB, tokenB)), /HANDOFF_RETRY_REQUIRED/);
  f.revoke();
  await assert.rejects(receiver(url, []).redeem(f.options("redeem")), /HANDOFF_RETRY_REQUIRED/);
});

test("receiver clears malformed / legacy parameters and never forwards them", async () => {
  const f = fixture();
  for (const href of [mediaOrigin + "/handoff?patient=synthetic#code=bad",
    mediaOrigin + "/handoff#code=bad", mediaOrigin + "/handoff"]) {
    const cleared = [];
    const r = receiver(href, cleared);
    assert.deepEqual(cleared, ["/handoff"]);
    await assert.rejects(r.redeem(f.options("redeem")), /HANDOFF_RETRY_REQUIRED/);
  }
  const url = await issueVideoHandoff(context, f.options("issue"));
  const r = receiver(url, []);
  r.discard();
  await assert.rejects(r.redeem(f.options("redeem")), /HANDOFF_RETRY_REQUIRED/);
});

test("account switch during session resolution or response parsing blocks the result", async () => {
  const f = fixture();
  let epoch = 1, calls = 0;
  const base = f.options("issue");
  await assert.rejects(issueVideoHandoff(context, {
    ...base, getEpoch: () => epoch, getSession: async () => { epoch++; return base.getSession(); },
    fetchImpl: async () => { calls++; throw new Error("unexpected"); },
  }), /HANDOFF_RETRY_REQUIRED/);
  assert.equal(calls, 0);
  const url = await issueVideoHandoff(context, base);
  const r = receiver(url, []);
  await assert.rejects(r.redeem({
    ...f.options("redeem"), getEpoch: () => epoch,
    fetchImpl: async () => ({ ok: true, json: async () => { epoch++; return context; } }),
  }), /HANDOFF_RETRY_REQUIRED/);
});

test("issuer rejects wrong destination and patient data in the link", async () => {
  const f = fixture();
  for (const url of ["https://untrusted.example.invalid/handoff#code=" + "a".repeat(43),
    mediaOrigin + "/handoff?patient=synthetic#code=" + "a".repeat(43)]) {
    await assert.rejects(issueVideoHandoff(context, {
      ...f.options("issue"), fetchImpl: async () => ({ ok: true, json: async () => ({ url, expiresAt: Date.now() + 60000 }) }),
    }), /HANDOFF_RETRY_REQUIRED/);
  }
});


function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("discard during session resolution prevents any handoff request", async () => {
  const f = fixture(), url = await issueVideoHandoff(context, f.options("issue"));
  const r = receiver(url, []), base = f.options("redeem"), session = deferred();
  let calls = 0;
  const pending = r.redeem({
    ...base, getSession: () => session.promise,
    fetchImpl: async () => { calls++; throw new Error("Unexpected request"); },
  });
  const rejected = assert.rejects(pending, /HANDOFF_RETRY_REQUIRED/);
  r.discard();
  session.resolve(await base.getSession());
  await rejected;
  assert.equal(calls, 0);
  await assert.rejects(r.redeem(base), /HANDOFF_RETRY_REQUIRED/);
});

test("discard interrupts transport and blocks late response despite an abort-ignoring adapter", async () => {
  const f = fixture(), url = await issueVideoHandoff(context, f.options("issue"));
  const r = receiver(url, []), started = deferred(), response = deferred();
  const pending = r.redeem({
    ...f.options("redeem"),
    fetchImpl: async (_url, init) => { started.resolve(init.signal); return response.promise; },
  });
  const rejected = assert.rejects(pending, /HANDOFF_RETRY_REQUIRED/);
  const signal = await started.promise;
  // A duplicate attempt must never take ownership of the first controller.
  await assert.rejects(r.redeem(f.options("redeem")), /HANDOFF_RETRY_REQUIRED/);
  assert.equal(signal.aborted, false);
  r.discard();
  assert.equal(signal.aborted, true);
  let parsed = false;
  response.resolve({ ok: true, json: async () => { parsed = true; return context; } });
  await rejected;
  assert.equal(parsed, false);
});

test("caller abort and discard during response parsing prevent delivery of patient context", async () => {
  for (const action of ["caller", "discard"]) {
    const f = fixture(), url = await issueVideoHandoff(context, f.options("issue"));
    const r = receiver(url, []), caller = new AbortController(), parsing = deferred(), body = deferred();
    const pending = r.redeem({
      ...f.options("redeem"), signal: caller.signal,
      fetchImpl: async (_url, init) => ({ ok: true, json: async () => { parsing.resolve(init.signal); return body.promise; } }),
    });
    const rejected = assert.rejects(pending, /HANDOFF_RETRY_REQUIRED/);
    const signal = await parsing.promise;
    if (action === "caller") caller.abort(); else r.discard();
    assert.equal(signal.aborted, true);
    body.resolve(context);
    await rejected;
    await assert.rejects(r.redeem(f.options("redeem")), /HANDOFF_RETRY_REQUIRED/);
  }
});
