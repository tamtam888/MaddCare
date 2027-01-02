// Synthetic text only, no actual provider/database/network calls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { callOpenAI } from "./aiHttpSafety.js";
import { prepareReportInput } from "./reportInput.js";
import { redactClinicalPayload } from "./aiPrivacy.js";
import { buildReportMetrics } from "./reportMetrics.js";

const payload = {
  model: "gpt-4o-mini",
  messages: [{ role: "system", content: "Synthetic instructions" }, { role: "user", content: "כאב 5/10, תרגול 3 סטים" }],
  temperature: 0.2, max_tokens: 800,
};

test("provider storage opt-out is mandatory and nonclinical metadata is stripped", async () => {
  const requested = {
    ...payload, store: true, user: "synthetic-account", metadata: { patient: "synthetic-id" },
    messages: payload.messages.map(m => ({ ...m, name: "synthetic-name", metadata: "synthetic" })),
    tools: [{ type: "function" }], stream: true,
  };
  const original = JSON.stringify(requested);
  const result = await callOpenAI({
    apiKey: "synthetic-key", payload: requested,
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.openai.com/v1/chat/completions");
      assert.deepEqual(JSON.parse(options.body), { ...payload, store: false });
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Synthetic response" } }] }) };
    },
  });
  assert.equal(result, "Synthetic response");
  assert.equal(JSON.stringify(requested), original);
});

test("malformed or non-text provider payload never reaches provider", async () => {
  for (const invalid of [
    {}, { ...payload, messages: [{ role: "user", content: "synthetic" }] },
    { ...payload, messages: [payload.messages[0], { role: "user", content: [{ type: "image_url" }] }] },
    { ...payload, messages: [...payload.messages, { role: "tool", content: "synthetic" }] },
    { ...payload, temperature: { patient: "synthetic-id" } },
  ]) {
    let calls = 0;
    await assert.rejects(callOpenAI({
      apiKey: "synthetic-key", payload: invalid,
      fetchImpl: async () => { calls++; throw new Error("Unexpected provider call"); },
    }), /OpenAI request failed/);
    assert.equal(calls, 0);
  }
});

test("report input keeps relative visit order, drops dates and IDs even in direct API input", () => {
  const visits = [
    { visitNo: 987654321, id: "synthetic-id", date: "15 December 2026", type: "visit", title: "Synthetic entry", summary: "Pain 4/10", patient: "synthetic-person", hasAudio: true },
    { visitNo: 123456789, date: "December 30 2026", summary: "כאב 5/10", audioUrl: "https://example.invalid/private" },
  ];
  const carePlan = { patientId: "synthetic-person", goals: [{ title: "Walk 10 m", status: "achieved", target: 10, notes: "contact fixture@example.invalid", id: "synthetic-id" }] };
  const original = JSON.stringify({ visits, carePlan });
  const { safeVisits, safeCarePlan } = prepareReportInput(visits, carePlan);
  assert.deepEqual(safeVisits.map(v => v.visitNo), [1, 2]);
  assert.deepEqual(safeVisits.map(v => v.hasAudio), [true, false]);
  const external = JSON.stringify(redactClinicalPayload({ visits: safeVisits, carePlan: safeCarePlan }));
  assert.doesNotMatch(external, /December|2026|987654321|123456789|synthetic-id|synthetic-person|example\.invalid/);
  assert.match(external, /Pain 4\/10/);
  assert.match(external, /כאב 5\/10/);
  assert.equal(safeCarePlan.goals[0].target, "10");
  assert.equal(buildReportMetrics({ visits: safeVisits, carePlan: safeCarePlan, totalHistoryCount: 2 }).goals.achieved, 1);
  assert.equal(JSON.stringify({ visits, carePlan }), original);
});

test("report input bounds record counts and ignores structured values", () => {
  const { safeVisits, safeCarePlan } = prepareReportInput(
    Array.from({ length: 31 }, () => ({ summary: "x".repeat(2500), title: ["synthetic-id"], hasAudio: "false" })),
    { goals: Array.from({ length: 31 }, () => ({ notes: { patient: "synthetic-id" } })),
      exercises: Array.from({ length: 61 }, () => ({ dosage: "3 x 10" })) },
  );
  assert.equal(safeVisits.length, 30);
  assert.equal(safeVisits[0].summary.length, 2200);
  assert.equal(safeVisits[0].title, "");
  assert.equal(safeVisits[0].hasAudio, false);
  assert.equal(safeCarePlan.goals.length, 30);
  assert.equal(safeCarePlan.goals[0].notes, "");
  assert.equal(safeCarePlan.exercises.length, 60);
  assert.equal(safeCarePlan.exercises[0].dosage, "3 x 10");
});
