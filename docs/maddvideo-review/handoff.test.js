import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { env } from "node:process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHandoff } from "./handoff";
import { createHandoffStore } from "./handoffStore";

// Reuse the existing pinned isolated PostgreSQL dependency when installed.
// The CI root suite has no nested dependency, so the PostgreSQL tests run
// from the separate review test command; root tests remain dependency-free.
const require = createRequire(new URL("../rls-review/package.json", import.meta.url));
let PGlite;
try { ({ PGlite } = require("@electric-sql/pglite")); } catch { /* separate test command */ }

if (env.REQUIRE_HANDOFF_DB === "1" && !PGlite) throw new Error("Isolated PostgreSQL test dependency is required");

const user = { userId: "synthetic-A", therapistId: "100000001", role: "therapist" };
const other = { userId: "synthetic-B", therapistId: "100000002", role: "admin" };
const data = { patientId: "synthetic-patient", mode: "intake", lang: "he" };
const destination = "https://pilot-media.example.invalid/handoff";
const authorize = vi.fn(async ({ authorization, patientId, operation }) => {
  if (patientId !== data.patientId || operation !== "capture") return { ok: false };
  const actor = authorization === "valid-A" ? user : authorization === "valid-B" ? other : null;
  return actor ? { ok: true, actor, patientId } : { ok: false };
});
const hash = code => createHash("sha256").update(code, "ascii").digest("hex");
const codeFrom = issued => new URLSearchParams(new URL(issued.url).hash.slice(1)).get("code");

// This store is only a unit-test double, never a deployment adapter.
function memoryStore() {
  const records = new Map();
  return {
    records,
    insert: async r => { if (records.has(r.digest)) return false; records.set(r.digest, r); return true; },
    find: async d => records.get(d),
    consume: async (d, r) => { if (records.get(d) !== r) return false; return records.delete(d); },
  };
}
function fixture(store = memoryStore()) {
  const service = createHandoff({ authorize, store, enabled: true, destination });
  return { service, store, issue: overrides => service.issue({ authorization: "valid-A", ...data, ...overrides }) };
}

describe("one-time video handoff", () => {
  it("is disabled by default and rejects non-HTTPS or untrusted URL components", async () => {
    for (const config of [{ enabled: false }, { enabled: "true" }, { destination: "http://example.invalid/handoff" },
      { destination: "https://example.invalid/handoff?patient=secret" },
      { destination: "https://user:pass@example.invalid/handoff" },
      { destination: "https://example.invalid/other" }]) {
      const s = createHandoff({ authorize, store: memoryStore(), enabled: true, destination, ...config });
      expect(await s.issue({ authorization: "valid-A", ...data })).toEqual({ ok: false, status: 503 });
    }
  });
  it("rejects invalid patient, mode, language and unauthenticated issuance", async () => {
    const f = fixture();
    for (const fields of [{ patientId: "../wrong" }, { mode: "other" }, { lang: "other" }, { authorization: "invalid" }]) {
      expect((await f.issue(fields)).ok).toBe(false);
    }
    expect(f.store.records.size).toBe(0);
  });
  it.each(["intake", "progress", "exercise"])("only passes an opaque fragment, preserving %s", async mode => {
    const f = fixture();
    const issued = await f.issue({ mode, patientName: "Private Synthetic", activePatients: ["secret"], tid: "forged" });
    expect(issued.ok).toBe(true);
    const url = new URL(issued.url);
    expect(url.origin + url.pathname).toBe(destination);
    expect(url.search).toBe("");
    expect(url.hash).toMatch(/^#code=[A-Za-z0-9_-]{43}$/);
    expect(issued.url).not.toContain("synthetic");
    const code = codeFrom(issued);
    expect(f.store.records.has(code)).toBe(false);
    expect(f.store.records.has(hash(code))).toBe(true);
    expect(await f.service.redeem({ authorization: "valid-A", code, patientId: "forged" }))
      .toEqual({ ok: true, patientId: data.patientId, mode, lang: "he" });
    expect((await f.service.redeem({ authorization: "valid-A", code })).ok).toBe(false);
  });
  it("requires the original verified user even if another user has clinical admin access", async () => {
    const f = fixture();
    const code = codeFrom(await f.issue());
    expect((await f.service.redeem({ authorization: "valid-B", code, userId: user.userId })).ok).toBe(false);
    expect((await f.service.redeem({ authorization: "forged", code })).ok).toBe(false);
    expect((await f.service.redeem({ authorization: "valid-A", code })).ok).toBe(true);
  });
  it("rechecks current access and consent at redemption", async () => {
    const f = fixture();
    const code = codeFrom(await f.issue());
    authorize.mockResolvedValueOnce({ ok: false });
    expect((await f.service.redeem({ authorization: "valid-A", code })).ok).toBe(false);
    expect(authorize).toHaveBeenLastCalledWith({ authorization: "valid-A", patientId: data.patientId, operation: "capture" });
  });
  it("denies expired or malformed codes and generic storage failures", async () => {
    const f = fixture();
    const code = codeFrom(await f.issue());
    f.store.records.get(hash(code)).expiresAt = Date.now() - 1;
    expect((await f.service.redeem({ authorization: "valid-A", code })).ok).toBe(false);
    expect((await f.service.redeem({ authorization: "valid-A", code: "invalid" })).status).toBe(400);
    f.store.find = async () => { throw new Error("private data"); };
    expect(await f.service.redeem({ authorization: "valid-A", code })).toEqual({ ok: false, status: 503 });
  });
});

describe.skipIf(!PGlite)("isolated PostgreSQL handoff storage", () => {
  let db;
  let store;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(await readFile(new URL("./handoff-store.sql", import.meta.url), "utf8"));
    store = createHandoffStore(db);
  }, 20000);
  afterAll(async () => { await db?.close(); });
  it("allows just one concurrent redemption across separate service instances", async () => {
    const a = fixture(store);
    const b = fixture(createHandoffStore(db));
    const code = codeFrom(await a.issue());
    const requests = await Promise.all([a, b].map(f => f.service.redeem({ authorization: "valid-A", code })));
    expect(requests.filter(r => r.ok)).toHaveLength(1);
    expect(await store.find(hash(code))).toBeNull();
  });
  it("rejects expired records and purges them", async () => {
    const f = fixture(store);
    const code = codeFrom(await f.issue());
    await db.query("UPDATE mc_handoff_private.codes SET expires_at_ms = 0 WHERE digest = $1", [hash(code)]);
    expect((await f.service.redeem({ authorization: "valid-A", code })).ok).toBe(false);
    await store.purgeExpired();
    expect((await db.query("SELECT * FROM mc_handoff_private.codes WHERE digest = $1", [hash(code)])).rows).toHaveLength(0);
  });
  it("denies direct access to the private schema from an unprivileged role", async () => {
    await db.exec("CREATE ROLE handoff_browser; SET ROLE handoff_browser");
    try { await expect(db.query("SELECT * FROM mc_handoff_private.codes")).rejects.toThrow(/permission denied/); }
    finally { await db.exec("RESET ROLE"); }
  });
});
