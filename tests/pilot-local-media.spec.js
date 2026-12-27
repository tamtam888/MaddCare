import { test, expect } from "@playwright/test";
import { env } from "node:process";

// Start Vite locally with no Supabase/Medplum/AI configuration before running.
// This test page is an intercepted empty document, not a deployed route.
const origin = "http://localhost:5173";
if (env.CHROMIUM_EXECUTABLE_PATH) test.use({ launchOptions: { executablePath: env.CHROMIUM_EXECUTABLE_PATH } });

test.beforeEach(async ({ page }) => {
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
});

test("audio isolates identical IDs and preserves bytes through account changes", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { audio, switchTo } = window.mediaFixture;
    switchTo("A");
    await audio.saveAudioBlob("shared-fixture-id", new Blob(["synthetic A"]));
    const writer = audio.captureAudioWriter();
    const pendingRead = audio.loadAudioBlob("shared-fixture-id").then(() => false, () => true);
    switchTo("B");
    const staleReadBlocked = await pendingRead;
    const bBefore = await audio.loadAudioBlob("shared-fixture-id");
    await audio.deleteAudioBlob("shared-fixture-id");
    await audio.saveAudioBlob("shared-fixture-id", new Blob(["synthetic B"]));
    await writer.save("completed-after-logout", new Blob(["synthetic delayed A"]));
    const bDelayed = await audio.loadAudioBlob("completed-after-logout");
    const bOwn = await (await audio.loadAudioBlob("shared-fixture-id")).text();
    switchTo("A");
    return { staleReadBlocked, bBefore, bDelayed, bOwn,
      aOwn: await (await audio.loadAudioBlob("shared-fixture-id")).text(),
      aDelayed: await (await audio.loadAudioBlob("completed-after-logout")).text(),
    };
  });
  expect(result).toEqual({ staleReadBlocked: true, bBefore: null, bDelayed: null,
    bOwn: "synthetic B", aOwn: "synthetic A", aDelayed: "synthetic delayed A" });
});

test("documents isolate list, blob reads and deletes even for the same patient ID", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { docs, switchTo } = window.mediaFixture;
    switchTo("A");
    const docA = await docs.addDocument("same-patient", new File(["synthetic A"], "a.pdf", { type: "application/pdf" }));
    switchTo("B");
    const initialB = await docs.listDocuments("same-patient");
    const forbidden = await docs.getDocumentBlob(docA.id);
    await docs.deleteDocument(docA.id);
    const docB = await docs.addDocument("same-patient", new File(["synthetic B"], "b.pdf", { type: "application/pdf" }));
    const b = await (await docs.getDocumentBlob(docB.id)).text();
    switchTo("A");
    const pending = docs.getDocumentBlob(docA.id).then(() => false, () => true);
    switchTo("B");
    const staleBlocked = await pending;
    switchTo("A");
    const a = await (await docs.getDocumentBlob(docA.id)).text();
    const aList = await docs.listDocuments("same-patient");
    const aCannotReadB = await docs.getDocumentBlob(docB.id);
    return { initialB, forbidden, a, b, aList: aList.map(d => d.filename), staleBlocked, aCannotReadB };
  });
  expect(result).toEqual({ initialB: [], forbidden: null, a: "synthetic A", b: "synthetic B",
    aList: ["a.pdf"], staleBlocked: true, aCannotReadB: null });
});

test("role changes and account reassignment cannot inherit media; forged flags are denied", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { audio, docs, switchTo } = window.mediaFixture;
    switchTo("A");
    await audio.saveAudioBlob("a", new Blob(["synthetic"]));
    await docs.addDocument("p", new File(["synthetic"], "a.pdf", { type: "application/pdf" }));
    const results = [];
    for (const target of ["admin", "reassigned"]) {
      switchTo(target);
      results.push([await audio.loadAudioBlob("a"), await docs.listDocuments("p")]);
    }
    switchTo(null);
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_role", "admin");
    localStorage.setItem("mc_therapistId", "100000001");
    const denied = await Promise.allSettled([audio.loadAudioBlob("a"), docs.listDocuments("p"), audio.saveAudioBlob("x", new Blob(["synthetic"]))]);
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
    const scoped = await audio.loadAudioBlob("legacy");
    const old = await new Promise((resolve, reject) => {
      const req = db.transaction("audio").objectStore("audio").get("legacy");
      req.onsuccess = () => resolve(req.result); req.onerror = reject;
    });
    db.close();
    return { scoped, original: await old.text() };
  });
  expect(result).toEqual({ scoped: null, original: "legacy synthetic" });
});
