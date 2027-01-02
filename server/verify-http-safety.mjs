// Real loopback HTTP parser with synthetic authorization; no cloud services.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";
import express from "express";
import { requireAiAuthorization } from "./aiAuthorization.js";
import { AI_JSON_LIMIT, handleSafeHttpError, callOpenAI, requireAiProviderApproval, bindAiClientDisconnect } from "./aiHttpSafety.js";

const syntheticPayload = {
  model: "gpt-4o-mini",
  messages: [{ role: "system", content: "Synthetic instructions" }, { role: "user", content: "Synthetic note" }],
  temperature: 0.2, max_tokens: 800,
};

test("authorized malformed, oversized and unsupported JSON never echoes clinical input", async () => {
  const app = express();
  let calls = 0;
  app.use("/api/ai", requireAiAuthorization(async header => ({ status: header === "Bearer synthetic" ? 200 : 401, userId: "12345678-1234-1234-1234-123456789abc" })));
  app.use(express.json({ limit: AI_JSON_LIMIT }));
  app.post("/api/ai/improve-visit", (_req, res) => {
    calls++;
    res.json({ ok: true });
  });
  app.use(handleSafeHttpError);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/api/ai/improve-visit`;
  const submit = (body, authorized = true, extra = {}) => fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Connection: "close",
      ...(authorized ? { Authorization: "Bearer synthetic" } : {}), ...extra },
    body,
  });
  try {
    const invalid = '{"text":"SYNTHETIC_CLINICAL_MARKER" broken}';
    for (const [body, status, code, auth, extra] of [
      [invalid, 401, "AUTH_REQUIRED", false, {}],
      [invalid, 400, "INVALID_REQUEST", true, {}],
      [JSON.stringify({ text: "SYNTHETIC_CLINICAL_MARKER".repeat(60000) }), 413, "REQUEST_TOO_LARGE", true, {}],
      ['{"text":"SYNTHETIC_CLINICAL_MARKER"}', 415, "UNSUPPORTED_REQUEST", true, { "Content-Encoding": "unsupported" }],
    ]) {
      const response = await submit(body, auth, extra);
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { error: code });
      assert.equal(calls, 0);
    }
    const valid = await submit(JSON.stringify({ text: "Synthetic note" }));
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), { ok: true });
    assert.equal(calls, 1);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("provider transport denies redirects and never reads error bodies", async () => {
  let errorRead = false;
  let count = 0;
  let observed;
  const args = { apiKey: "synthetic-key", payload: syntheticPayload };
  await assert.rejects(callOpenAI({ ...args, fetchImpl: async (url, options) => {
    count++;
    observed = { url, options };
    return { ok: false, status: 307, json: async () => { errorRead = true; } };
  } }), /OpenAI request failed/);
  assert.equal(count, 1);
  assert.equal(observed.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(observed.options.redirect, "error");
  assert.equal(observed.options.cache, "no-store");
  assert.equal(observed.options.headers.Authorization, "Bearer synthetic-key");
  assert.equal(errorRead, false);
  const output = await callOpenAI({ ...args, fetchImpl: async () => ({
    ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: " Synthetic result " } }] }),
  }) });
  assert.equal(output, "Synthetic result");
});

test("provider timeout remains active during response body processing", async () => {
  await assert.rejects(callOpenAI({ apiKey: "synthetic-key", payload: syntheticPayload, timeoutMs: 20,
    fetchImpl: async (_url, options) => ({
      ok: true,
      json: () => new Promise((_resolve, reject) => {
        if (options.signal.aborted) reject(new Error("synthetic abort"));
        else options.signal.addEventListener("abort", () => reject(new Error("synthetic abort")), { once: true });
      }),
    }),
  }), /OpenAI request timed out/);
});

test("only a complete non-refused assistant text response can become a clinical draft", async () => {
  const valid = { finish_reason: "stop", message: { role: "assistant", content: "Synthetic complete note", refusal: null } };
  const bad = [
    ...["length", "content_filter", "tool_calls", "function_call", undefined, null].map(reason => [{ ...valid, finish_reason: reason }]),
    [{ ...valid, message: { ...valid.message, refusal: "Synthetic refusal" } }],
    [{ ...valid, message: { ...valid.message, tool_calls: [{ id: "synthetic" }] } }],
    [{ ...valid, message: { ...valid.message, function_call: { name: "synthetic" } } }],
    [{ ...valid, message: { ...valid.message, role: "user" } }],
    ...[null, "", " ", {}, ["Synthetic text"], 123].map(content => [{ ...valid, message: { ...valid.message, content } }]),
    [], [valid, valid], null,
  ];
  for (const choices of bad) {
    await assert.rejects(callOpenAI({ apiKey: "synthetic-key", payload: syntheticPayload,
      fetchImpl: async () => ({ ok: true, json: async () => ({ choices }) }),
    }), { message: "OpenAI request failed" });
  }
  const output = await callOpenAI({ apiKey: "synthetic-key", payload: syntheticPayload,
    fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [valid] }) }),
  });
  assert.equal(output, "Synthetic complete note");
});

test("unapproved provider configuration rejects requests before clinical body parsing", async () => {
  for (const approval of [undefined, "", "true", "APPROVED", "approved ", "denied"]) {
    const app = express();
    let parsed = 0;
    let providerCalls = 0;
    app.use("/api/ai", requireAiProviderApproval(approval));
    app.use((_req, _res, next) => { parsed++; next(); });
    app.use(express.json());
    app.post("/api/ai/improve-visit", (_req, res) => { providerCalls++; res.json({ ok: true }); });
    app.post("/api/ai/treatment-report", (_req, res) => { providerCalls++; res.json({ ok: true }); });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      for (const path of ["improve-visit", "treatment-report"]) {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ai/${path}`, {
          method: "POST", headers: { "Content-Type": "application/json", Connection: "close", "X-AI-Approval": "approved" },
          body: '{"text":"SYNTHETIC_PRIVATE_MARKER" broken}',
        });
        assert.equal(response.status, 503);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.deepEqual(await response.json(), { error: "AI_SERVICE_UNAVAILABLE" });
      }
      assert.equal(parsed, 0);
      assert.equal(providerCalls, 0);
    } finally {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  }
});

test("explicit operator approval preserves the existing authorized request flow", () => {
  let passed = 0;
  requireAiProviderApproval("approved")({}, {
    setHeader: () => assert.fail("Approved request unexpectedly denied"),
    status: () => assert.fail("Approved request unexpectedly denied"),
  }, () => { passed++; });
  assert.equal(passed, 1);
});

test("client disconnect aborts provider work but normal response completion does not", async () => {
  for (const finished of [true, false]) {
    const req = {};
    const res = new EventEmitter();
    res.writableFinished = finished;
    bindAiClientDisconnect(req, res, () => {});
    if (finished) res.emit("finish");
    res.emit("close");
    assert.equal(req.aiAbortSignal.aborted, !finished);
  }
  const already = AbortSignal.abort();
  await assert.rejects(callOpenAI({ apiKey: "synthetic-key", payload: syntheticPayload,
    signal: already, fetchImpl: () => assert.fail("Cancelled request reached provider"),
  }), { message: "AI request cancelled" });

  const controller = new AbortController();
  await assert.rejects(callOpenAI({ apiKey: "synthetic-key", payload: syntheticPayload,
    signal: controller.signal, fetchImpl: async (_url, options) => ({
      ok: true, json: () => {
        controller.abort();
        assert.equal(options.signal.aborted, true);
        return Promise.reject(new Error("synthetic abort"));
      },
    }),
  }), { message: "AI request cancelled" });
});
