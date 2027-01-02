import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { env } from "node:process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHandoff } from "./handoff";
import { createMediaAuthorizer } from "./mediaAuthorization";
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

// Integration rehearsal: actual candidate RLS + server authorizer + private
// handoff storage. Only Auth/PostgREST transport is simulated; no external calls.
describe.skipIf(!PGlite)("MaddVideo handoff with actual isolated MedicalCare RLS", () => {
  let db, service, authorize;
  const actors = ["therapist", "therapist", "admin", "system_admin"].map((role, i) => ({
    role, tid: "10000000" + (i + 1),
    uid: "00000000-0000-4000-8000-00000000000" + (i + 1),
    sid: "00000000-0000-4000-9000-00000000000" + (i + 1),
    token: "synthetic.token.signature" + (i + 1),
  }));
  const [a, b, clinical, directory] = actors;
  const claims = actor => ({medicalcare_therapist_id:actor.tid, medicalcare_role:actor.role, medicalcare_active:true});
  const header = actor => "Bearer " + actor.token;
  const fixturePatient = "synthetic-media-a";

  // No fake patient results: execute actual column-specific queries under
  // authenticated role and simulated JWT claims in a scoped transaction.
  function createClient(_url, _key, options) {
    const actor = actors.find(x => header(x) === options.global.headers.Authorization);
    return {
      auth: {getUser: async token => {
        if (!actor || actor.token !== token) return {data:null,error:{code:"invalid"}};
        const {rows} = await db.query("select id, email_confirmed_at, is_anonymous, raw_app_meta_data as app_metadata from auth.users where id=$1", [actor.uid]);
        return {data:{user:rows[0]},error:null};
      }},
      from(table) {
        let projection, filter, value;
        return {
          select(fields) { projection = fields; return this; },
          eq(column, v) { filter = column; value = v; return this; },
          async maybeSingle() {
            let sql;
            if (table === "profiles" && projection === "national_id,role,active" && filter === "national_id") {
              sql = "select national_id,role,active from public.profiles where national_id=$1";
            } else if (table === "mc_patients" && projection === "id_number,therapist_id,allowed_therapists,video_consent:data->videoConsentGiven,video_consent_date:data->>videoConsentDate" && filter === "id_number") {
              sql = "select id_number,therapist_id,allowed_therapists,data->'videoConsentGiven' as video_consent,data->>'videoConsentDate' as video_consent_date from public.mc_patients where id_number=$1";
            } else throw new Error("Unreviewed projection");
            try {
              return await db.transaction(async tx => {
                await tx.exec("set local role authenticated");
                await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:actor.uid,session_id:actor.sid,app_metadata:claims(actor)})]);
                const {rows} = await tx.query(sql,[value]);
                return {data:rows[0] ?? null,error:null};
              });
            } catch { return {data:null,error:{code:"query-denied"}}; }
          },
        };
      },
    };
  }

  const issue = (actor, patientId=fixturePatient, lang="he", mode="intake") =>
    service.issue({authorization:header(actor),patientId,lang,mode});
  const redeem = (actor, code) => service.redeem({authorization:header(actor),code});

  beforeAll(async () => {
    db = new PGlite();
    for (const path of ["../rls-review/fixture.sql", "../rls-review/proposed-policy.sql", "./handoff-store.sql"]) {
      if (path.includes("proposed-policy")) await db.exec("set medicalcare.review_synthetic='1'");
      await db.exec(await readFile(new URL(path,import.meta.url),"utf8"));
    }
    for (const actor of actors) {
      await db.query("insert into auth.users(id,raw_app_meta_data,email_confirmed_at,is_anonymous) values($1,$2,now(),false)",[actor.uid,claims(actor)]);
      await db.query("insert into auth.sessions(id,user_id) values($1,$2)",[actor.sid,actor.uid]);
      await db.query("insert into public.profiles(national_id,role,active,auth_user_id) values($1,$2,true,$3)",[actor.tid,actor.role,actor.uid]);
    }
    for (const [id,owner] of [[fixturePatient,a],["synthetic-media-b",b]]) {
      await db.query("insert into public.mc_patients(id_number,therapist_id,data) values($1,$2,$3)",[id,owner.tid,{idNumber:id,therapistId:owner.tid,allowedTherapists:[],videoConsentGiven:true,videoConsentDate:"2026-01-01T00:00:00Z"}]);
    }
    authorize = createMediaAuthorizer({createClient, authUrl:"https://izuowmxsmpaxodookqib.supabase.co",publishableKey:"sb_publishable_fixture",reviewedRls:true});
    service = createHandoff({authorize,store:createHandoffStore(db),destination,enabled:true});
  },20000);
  afterAll(async () => { await db?.close(); });

  it("isolates therapists, permits clinical admin, denies non-clinical admin and forged credentials",async () => {
    expect((await issue(a)).ok).toBe(true);
    expect((await issue(b,"synthetic-media-b")).ok).toBe(true);
    expect((await issue(b)).ok).toBe(false);
    expect((await issue(clinical)).ok).toBe(true);
    expect((await issue(directory)).ok).toBe(false);
    expect((await service.issue({...data,patientId:fixturePatient,authorization:"Bearer synthetic.forged.signature",role:"admin",tid:a.tid})).ok).toBe(false);
  });
  it.each([["he","intake"],["en","progress"],["he","exercise"]])("preserves %s %s context without URL identity or replay",async (lang,mode) => {
    const issued = await issue(a,fixturePatient,lang,mode);
    expect(issued.ok).toBe(true);
    expect(issued.url).not.toContain(fixturePatient);
    const code = codeFrom(issued);
    expect((await redeem(b,code)).ok).toBe(false);
    expect((await redeem(clinical,code)).ok).toBe(false);
    expect(await redeem(a,code)).toEqual({ok:true,patientId:fixturePatient,lang,mode});
    expect((await redeem(a,code)).ok).toBe(false);
  });
  it("rejects outstanding handoff and new capture after actual consent revocation",async () => {
    const code = codeFrom(await issue(a));
    await db.query("update public.mc_patients set data=data||'{\"videoConsentGiven\":false,\"videoConsentDate\":null}'::jsonb where id_number=$1",[fixturePatient]);
    try {
      expect((await redeem(a,code)).ok).toBe(false);
      expect((await issue(clinical)).ok).toBe(false);
      expect((await authorize({authorization:header(a),patientId:fixturePatient,operation:"upload"})).ok).toBe(false);
    } finally {
      await db.query("update public.mc_patients set data=data||'{\"videoConsentGiven\":true,\"videoConsentDate\":\"2026-01-01T00:00:00Z\"}'::jsonb where id_number=$1",[fixturePatient]);
    }
  });
  it("requires current sharing and denies redemption after share removal",async () => {
    await db.query("update public.mc_patients set allowed_therapists=$1,data=jsonb_set(data,'{allowedTherapists}',to_jsonb($1::text[])) where id_number=$2",[[b.tid],fixturePatient]);
    let code;
    try {
      const issued = await issue(b);
      expect(issued.ok).toBe(true);
      code = codeFrom(issued);
    } finally {
      await db.query("update public.mc_patients set allowed_therapists='{}',data=jsonb_set(data,'{allowedTherapists}','[]') where id_number=$1",[fixturePatient]);
    }
    expect((await redeem(b,code)).ok).toBe(false);
    expect((await issue(b)).ok).toBe(false);
  });
  it("rejects a previously issued handoff after server-side session revocation despite simulated stale claims",async () => {
    const code = codeFrom(await issue(a));
    await db.query("delete from auth.sessions where id=$1",[a.sid]);
    try {
      expect((await redeem(a,code)).ok).toBe(false);
      expect((await issue(a)).ok).toBe(false);
      expect((await issue(b,"synthetic-media-b")).ok).toBe(true);
    } finally { await db.query("insert into auth.sessions(id,user_id) values($1,$2)",[a.sid,a.uid]); }
  });
});
