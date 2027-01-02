import { test, expect } from "@playwright/test";
import { env } from "node:process";

// Start Vite locally with no Supabase/Medplum/AI configuration before running.
// This test page is an intercepted empty document, not a deployed route.
const origin = "http://localhost:5173";
if (env.CHROMIUM_EXECUTABLE_PATH) test.use({ launchOptions: { executablePath: env.CHROMIUM_EXECUTABLE_PATH } });

async function initializeMediaPage(page) {
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/__synthetic_media_test__") {
      return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Isolated synthetic media test</title>" });
    }
    return route.continue();
  });
  await page.goto(origin + "/__synthetic_media_test__");
  await page.evaluate(async () => {
    const auth = await import("/src/lib/pilotSession.js");
    const { isSupabaseConfigured } = await import("/src/lib/supabase.js");
    if (auth.syntheticAuth || isSupabaseConfigured) throw new Error("Expected unconfigured production-path test");
    const audio = await import("/src/utils/audioStorage.js");
    const docs = await import("/src/services/documentsStore.js");
    const identity = (userId, therapistId, isAdmin = false) => ({
      userId, therapistId, isAdmin, role: isAdmin ? "admin" : "therapist", expiresAt: Date.now() + 600000,
    });
    window.mediaFixture = {
      audio, docs,
      switchTo: target => {
        auth.clearPilotIdentity();
        if (target === "A") auth.activatePilotIdentity(identity("synthetic-account-A", "100000001"));
        if (target === "B") auth.activatePilotIdentity(identity("synthetic-account-B", "100000002"));
        if (target === "reassigned") auth.activatePilotIdentity(identity("synthetic-new-account", "100000001"));
        if (target === "admin") auth.activatePilotIdentity(identity("synthetic-account-A", "100000001", true));
      },
    };
  });
}

test.beforeEach(async ({ page }) => initializeMediaPage(page));

test("audio isolates identical IDs and preserves bytes through account changes", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { audio, switchTo } = window.mediaFixture;
    switchTo("A");
    await audio.saveAudioBlob("shared-fixture-id", new Blob(["synthetic A"]), "synthetic-patient");
    const writer = audio.captureAudioWriter("synthetic-patient");
    const pendingRead = audio.loadAudioBlob("shared-fixture-id", "synthetic-patient").then(() => false, () => true);
    switchTo("B");
    const staleReadBlocked = await pendingRead;
    const bBefore = await audio.loadAudioBlob("shared-fixture-id", "synthetic-patient");
    await audio.deleteAudioBlob("shared-fixture-id", "synthetic-patient");
    await audio.saveAudioBlob("shared-fixture-id", new Blob(["synthetic B"]), "synthetic-patient");
    await writer.save("completed-after-logout", new Blob(["synthetic delayed A"]));
    const bDelayed = await audio.loadAudioBlob("completed-after-logout", "synthetic-patient");
    const bOwn = await (await audio.loadAudioBlob("shared-fixture-id", "synthetic-patient")).text();
    switchTo("A");
    return { staleReadBlocked, bBefore, bDelayed, bOwn,
      aOwn: await (await audio.loadAudioBlob("shared-fixture-id", "synthetic-patient")).text(),
      aDelayed: await (await audio.loadAudioBlob("completed-after-logout", "synthetic-patient")).text(),
    };
  });
  expect(result).toEqual({ staleReadBlocked: true, bBefore: null, bDelayed: null,
    bOwn: "synthetic B", aOwn: "synthetic A", aDelayed: "synthetic delayed A" });
});

test("audio IDs cannot be read, removed or overwritten from another patient in the same account", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const {audio,switchTo}=window.mediaFixture;
    switchTo("A");
    await audio.saveAudioBlob("same-id",new Blob(["patient A"]),"patient-a");
    const wrong=await audio.loadAudioBlob("same-id","patient-b");
    const removed=await audio.deleteAudioBlob("same-id","patient-b");
    const overwrite=await audio.saveAudioBlob("same-id",new Blob(["patient B"]),"patient-b").then(()=>false,()=>true);
    const missing=await audio.loadAudioBlob("same-id").then(()=>false,()=>true);
    const original=await (await audio.loadAudioBlob("same-id","patient-a")).text();
    return {wrong,removed,overwrite,missing,original};
  });
  expect(result).toEqual({wrong:null,removed:false,overwrite:true,missing:true,original:"patient A"});
});

test("documents isolate list, blob reads and deletes even for the same patient ID", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { docs, switchTo } = window.mediaFixture;
    switchTo("A");
    const docA = await docs.addDocument("same-patient", new File(["synthetic A"], "a.pdf", { type: "application/pdf" }));
    switchTo("B");
    const initialB = await docs.listDocuments("same-patient");
    const forbidden = await docs.getDocumentBlob(docA.id, "same-patient");
    await docs.deleteDocument(docA.id, "same-patient");
    const docB = await docs.addDocument("same-patient", new File(["synthetic B"], "b.pdf", { type: "application/pdf" }));
    const b = await (await docs.getDocumentBlob(docB.id, "same-patient")).text();
    switchTo("A");
    const pending = docs.getDocumentBlob(docA.id, "same-patient").then(() => false, () => true);
    switchTo("B");
    const staleBlocked = await pending;
    switchTo("A");
    const a = await (await docs.getDocumentBlob(docA.id, "same-patient")).text();
    const aList = await docs.listDocuments("same-patient");
    const aCannotReadB = await docs.getDocumentBlob(docB.id, "same-patient");
    return { initialB, forbidden, a, b, aList: aList.map(d => d.filename), staleBlocked, aCannotReadB };
  });
  expect(result).toEqual({ initialB: [], forbidden: null, a: "synthetic A", b: "synthetic B",
    aList: ["a.pdf"], staleBlocked: true, aCannotReadB: null });
});

test("document patient keys and same-account re-login reject stale reads", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { audio, docs, switchTo } = window.mediaFixture;
    switchTo("A");
    const a = await docs.addDocument("patient-a", new File(["A"], "a.pdf", { type:"application/pdf" }));
    const b = await docs.addDocument("patient-b", new File(["B"], "b.pdf", { type:"application/pdf" }));
    await audio.saveAudioBlob("a", new Blob(["audio A"]), "synthetic-patient");
    const wrongRead = await docs.getDocumentBlob(a.id, "patient-b");
    const wrongDelete = await docs.deleteDocument(a.id, "patient-b");
    const noKey = await docs.getDocumentBlob(a.id).then(()=>false,()=>true);
    const writer = audio.captureAudioWriter("synthetic-patient");
    const pending = Promise.allSettled([docs.getDocumentBlob(a.id,"patient-a"),audio.loadAudioBlob("a", "synthetic-patient")]);
    switchTo(null); switchTo("A");
    const stale = (await pending).map(result => result.status);
    const current = writer.isCurrent();
    await writer.save("late", new Blob(["late"]));
    const original = await (await docs.getDocumentBlob(a.id,"patient-a")).text();
    const correctDelete = await docs.deleteDocument(a.id,"patient-a");
    const removed = await docs.getDocumentBlob(a.id,"patient-a");
    const other = await (await docs.getDocumentBlob(b.id,"patient-b")).text();
    return {wrongRead,wrongDelete,noKey,stale,current,original,correctDelete,removed,other,
      late:await (await audio.loadAudioBlob("late", "synthetic-patient")).text()};
  });
  expect(result).toEqual({wrongRead:null,wrongDelete:false,noKey:true,stale:["rejected","rejected"],current:false,
    original:"A",correctDelete:true,removed:null,other:"B",late:"late"});
});

test("role changes and account reassignment cannot inherit media; forged flags are denied", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { audio, docs, switchTo } = window.mediaFixture;
    switchTo("A");
    await audio.saveAudioBlob("a", new Blob(["synthetic"]), "synthetic-patient");
    await docs.addDocument("p", new File(["synthetic"], "a.pdf", { type: "application/pdf" }));
    const results = [];
    for (const target of ["admin", "reassigned"]) {
      switchTo(target);
      results.push([await audio.loadAudioBlob("a", "synthetic-patient"), await docs.listDocuments("p")]);
    }
    switchTo(null);
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_role", "admin");
    localStorage.setItem("mc_therapistId", "100000001");
    const denied = await Promise.allSettled([audio.loadAudioBlob("a", "synthetic-patient"), docs.listDocuments("p"), audio.saveAudioBlob("x", new Blob(["synthetic"]), "synthetic-patient")]);
    return { results, denied: denied.map(r => r.status) };
  });
  expect(result).toEqual({ results: [[null, []], [null, []]], denied: ["rejected", "rejected", "rejected"] });
});

test("legacy audio is quarantined without deleting it", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { audio, switchTo } = window.mediaFixture;
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("medicalcare-db", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("audio");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction("audio", "readwrite");
      tx.objectStore("audio").put(new Blob(["legacy synthetic"]), "legacy");
      tx.oncomplete = resolve; tx.onerror = reject;
    });
    switchTo("A");
    const scoped = await audio.loadAudioBlob("legacy", "synthetic-patient");
    const old = await new Promise((resolve, reject) => {
      const req = db.transaction("audio").objectStore("audio").get("legacy");
      req.onsuccess = () => resolve(req.result); req.onerror = reject;
    });
    db.close();
    return { scoped, original: await old.text() };
  });
  expect(result).toEqual({ scoped: null, original: "legacy synthetic" });
});

test("encrypted review archive survives page closure and denies offline or switched accounts", async ({ page, context }) => {
  const setup = async () => {
    const auth = await import("/src/lib/pilotSession.js");
    const { patientJournalKey } = await import("/src/utils/patientIdentity.js");
    const recovery = await import("/docs/local-recovery-review/stagedMediaRecovery.js");
    const { audio, docs, switchTo } = window.mediaFixture;
    const root = await navigator.storage.getDirectory();
    const directory = {
      queryPermission: async () => "granted",
      getFileHandle: (...args) => root.getFileHandle(...args),
    };
    const scope = () => patientJournalKey(auth.currentPilotIdentity());
    const request = () => ({
      directory, scope: scope(), isCurrent: s => s === scope(),
      authorizePatient: async id => navigator.onLine && id === "synthetic-patient",
      passphrase: "synthetic browser archive passphrase",
    });
    window.recoveryFixture = { recovery, request, switchTo, audio, docs, auth };
  };
  await page.evaluate(setup);
  const saved = await page.evaluate(async () => {
    const { recovery, request, switchTo, audio, docs } = window.recoveryFixture;
    switchTo("A");
    await audio.saveAudioBlob("audio-A", new Blob(["synthetic audio"], { type: "audio/webm" }), "synthetic-patient");
    await docs.addDocument("synthetic-medplum", new File(["synthetic document"], "private.pdf", { type: "application/pdf" }));
    const patient = { idNumber: "synthetic-patient", therapistId: "100000001", medplumId: "synthetic-medplum",
      firstName: "Synthetic original", history: [{ id: "history-A", audioId: "audio-A" }] };
    return recovery.persistMediaReview({ ...request(),
      checkpoint: { version: 1, scope: request().scope, current: { day: "2026-12-27",
        patients: [patient], pending: { version: 1, entries: [] } }, previous: null },
      listDocuments: docs.listDocuments,
      readMedia: (type, id, patientKey) => type === "audio" ? audio.loadAudioBlob(id, patientKey) : docs.getDocumentBlob(id, patientKey),
    });
  });
  expect(saved).toMatchObject({ verified: true, fileCount: 2 });
  await context.setOffline(true);
  try {
    expect(await page.evaluate(async filename => {
      const { recovery, request } = window.recoveryFixture;
      return recovery.openMediaReview({ ...request(), filename }).then(() => false, () => true);
    }, saved.filename)).toBe(true);
  } finally { await context.setOffline(false); }
  await page.close();
  const reopened = await context.newPage();
  await initializeMediaPage(reopened);
  await reopened.evaluate(setup);
  const result = await reopened.evaluate(async filename => {
    const { recovery, request, switchTo, auth } = window.recoveryFixture;
    switchTo("B");
    const otherDenied = await recovery.openMediaReview({ ...request(), filename }).then(() => false, () => true);
    switchTo("A");
    const review = await recovery.openMediaReview({ ...request(), filename });
    const plan = recovery.previewMediaRestore({ review, ...request(), identity: auth.currentPilotIdentity(),
      destination: { patientIds: ["synthetic-patient"], pendingPatientIds: [], audioIds: [], documentIds: [] } });
    return { otherDenied, media: review.files.map(file => new TextDecoder().decode(file.bytes)),
      held: plan.held.length, entries: plan.entries.length };
  }, saved.filename);
  expect(result).toEqual({ otherDenied: true, media: ["synthetic audio", "synthetic document"], held: 2, entries: 0 });
});
