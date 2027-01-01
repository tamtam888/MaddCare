import { expect, it } from "vitest";
import { createAiOriginPolicy, requireAiOrigin } from "./aiOriginPolicy.js";

it("fails closed for absent, wildcard, malformed or partially invalid production configuration", () => {
  for (const configured of [undefined, "", "*", "https://*.example.invalid", "http://app.example.invalid", "https://app.example.invalid/path",
    "https://app.example.invalid,*", "https://user@app.example.invalid", "https://app.example.invalid?query=1"]) {
    const policy = createAiOriginPolicy({ configured });
    expect(policy.ready).toBe(false);
    expect(policy.allows("https://app.example.invalid")).toBe(false);
    expect(policy.status(undefined)).toBe(503);
  }
});
it("matches exact approved HTTPS origins and keeps non-browser callers subject to later authorization", () => {
  const policy = createAiOriginPolicy({ configured: "https://app.example.invalid, https://preview.example.invalid/" });
  expect(policy.ready).toBe(true);
  expect(policy.allows("https://app.example.invalid")).toBe(true);
  expect(policy.allows("https://preview.example.invalid")).toBe(true);
  for (const origin of ["null", "https://app.example.invalid.attacker.invalid", "https://app.example.invalid:8443", "http://app.example.invalid"]) {
    expect(policy.allows(origin)).toBe(false);
    expect(policy.status(origin)).toBe(403);
  }
  expect(policy.status(undefined)).toBe(200);
  expect(policy.allows(undefined)).toBe(false);
});
it("defaults to loopback on known frontend ports only in explicit development", () => {
  const policy = createAiOriginPolicy({ development: true });
  expect(policy.allows("http://localhost:5173")).toBe(true);
  expect(policy.allows("http://127.0.0.1:4173")).toBe(true);
  expect(policy.allows("http://localhost:8080")).toBe(false);
  expect(policy.allows("https://other.example.invalid")).toBe(false);
});
it("rejects before later middleware with fixed no-store error", () => {
  const policy = createAiOriginPolicy({ configured: "https://app.example.invalid" });
  let status, body, cache, next = 0;
  const res = { setHeader(key, value) { if (key === "Cache-Control") cache = value; },
    status(value) { status = value; return this; }, json(value) { body = value; } };
  requireAiOrigin(policy)({ get: () => "https://other.example.invalid" }, res, () => { next++; });
  expect({ status, body, cache, next }).toEqual({ status: 403, body: { error: "AI_ORIGIN_NOT_ALLOWED" }, cache: "no-store", next: 0 });
  requireAiOrigin(policy)({ get: () => "https://app.example.invalid" }, res, () => { next++; });
  expect(next).toBe(1);
});
