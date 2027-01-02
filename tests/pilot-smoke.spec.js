import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";

const baseURL = "http://127.0.0.1:4173";

test.beforeEach(async ({ page }) => {
  // Never connect this smoke test to live databases or clinical services.
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL ? route.continue() : route.abort();
  });
});

test("production bundle renders privacy notice and lazy login page", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(baseURL);
  await page.getByRole("button", { name: "English", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Privacy & Confidentiality Notice" })).toBeVisible();
  const proceed = page.getByRole("button", { name: "Continue to Login" });
  await expect(proceed).toBeDisabled();
  await page.getByRole("checkbox").check();
  await proceed.click();
  await expect(page.getByRole("heading", { name: "MedicalCare" })).toBeVisible();
  await expect(page.locator("#login_full_name")).toBeVisible();
  await expect(page.locator("#login_id_number")).toBeVisible();
  await page.reload();
  await expect(page.locator("#login_full_name")).toBeVisible();
  expect(errors).toEqual([]);
});

test("unauthenticated navigation to a patient route redirects to login", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(baseURL + "/patients/synthetic-001");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("button", { name: "English", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Privacy & Confidentiality Notice" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("existing synthetic local records migrate to real browser IndexedDB", async ({ page }) => {
  const record = {
    idNumber: "synthetic-001",
    firstName: "Synthetic",
    history: [{ id: "test-history" }],
    reports: [{ id: "test-report" }],
    carePlans: [{ id: "test-plan" }],
  };
  await page.addInitScript(patient => {
    localStorage.setItem("patients", JSON.stringify([patient]));
  }, record);
  await page.goto(baseURL);
  await expect(page).toHaveURL(/\/login$/);
  await expect.poll(async () => page.evaluate(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some(db => db.name === "medicalcare_local")) return null;
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("medicalcare_local", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains("kv")) {
          db.close();
          resolve(null);
          return;
        }
        const tx = db.transaction("kv", "readonly");
        const request = tx.objectStore("kv").get("patients_v1");
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
        tx.oncomplete = () => db.close();
      };
    });
  })).toEqual([expect.objectContaining(record)]);
  const original = await page.evaluate(() => JSON.parse(localStorage.getItem("patients")));
  expect(original).toEqual([record]);
});

test("clinical admin can manage multiple therapists on the same patient without duplicates", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
    localStorage.setItem("mc_therapistId", "900000009");
    localStorage.setItem("mc_role", "admin");
    localStorage.setItem("mc_ui_lang", "en");
    localStorage.setItem("mc_therapists", JSON.stringify([
      { idNumber: "900000001", fullName: "Synthetic Owner", username: "owner", role: "therapist" },
      { idNumber: "900000002", fullName: "Synthetic B", username: "b", role: "therapist" },
      { idNumber: "900000003", fullName: "Synthetic C", username: "c", role: "therapist" },
      { idNumber: "900000004", fullName: "Synthetic Inactive", username: "inactive", role: "therapist", active: false },
      { idNumber: "900000005", fullName: "Synthetic Directory", username: "directory", role: "system_admin" },
    ]));
    localStorage.setItem("patients", JSON.stringify([
      { idNumber: "synthetic-shared", firstName: "Synthetic", lastName: "Shared", therapistId: "900000001",
        allowedTherapists: ["900000002"], history: [], reports: [], carePlans: [] },
    ]));
  });
  await page.goto(baseURL + "/patients/synthetic-shared");
  const section = page.locator(".pd-card").filter({ has: page.getByRole("button", { name: /Shared access/ }) });
  await section.getByRole("button", { name: /Shared access/ }).click();
  const select = section.locator("select");
  await expect(section.locator(".therapist-list-item")).toHaveCount(1);
  await expect(section.locator(".therapist-list-item")).toContainText("Synthetic B");
  await expect(select.locator('option[value="900000003"]')).toHaveCount(1);
  for (const id of ["900000001", "900000002", "900000004", "900000005"]) {
    await expect(select.locator(`option[value="${id}"]`)).toHaveCount(0);
  }
  await select.selectOption("900000003");
  await expect(section.locator(".therapist-list-item")).toHaveCount(2);
  await expect(section.locator(".therapist-list-item").filter({ hasText: "Synthetic C" })).toBeVisible();
  await section.locator(".therapist-list-item").filter({ hasText: "Synthetic B" }).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(section.locator(".therapist-list-item")).toHaveCount(1);
  await expect(section.locator(".therapist-list-item")).toContainText("Synthetic C");
  expect(errors).toEqual([]);
});

test("patient workflow keeps edits, history and care plans isolated across routes", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // This test seeds an isolated browser only. The beforeEach rule prevents
  // any network access to real clinical services.
  await page.addInitScript(() => {
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
    localStorage.setItem("mc_therapistId", "synthetic-owner");
    localStorage.setItem("mc_role", "therapist");
    localStorage.setItem("mc_ui_lang", "en");
    localStorage.setItem("patients", JSON.stringify([
      { idNumber: "synthetic-a", firstName: "Synthetic", lastName: "Alpha", phone: "0501111111", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
      { idNumber: "synthetic-b", firstName: "Synthetic", lastName: "Beta", phone: "0502222222", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
    ]));
  });
  await page.goto(baseURL + "/patients");
  await expect(page.locator(".patient-row")).toHaveCount(2);
  await page.locator(".patient-row").filter({ hasText: "Synthetic Alpha" }).click();
  await expect(page).toHaveURL(/\/patients\/synthetic-a$/);
  await expect(page.getByRole("heading", { name: "Synthetic Alpha", exact: true })).toBeVisible();

  const details = page.locator(".pd-card").filter({ has: page.locator(".pd-title", { hasText: /^Patient details$/ }) });
  await details.locator(".pd-header-btn").click();
  await details.getByText("0501111111", { exact: true }).click();
  await details.locator('input[type="tel"]').fill("0503333333");
  await details.locator('input[type="tel"]').blur();
  await expect(details.getByText("0503333333", { exact: true })).toBeVisible();
  // A state update must not remount the active section.
  await expect(details.locator(".pd-header-btn")).toHaveAttribute("aria-expanded", "true");

  const history = page.locator(".pd-card").filter({ has: page.locator(".patient-history-card") });
  await history.locator(".pd-header-btn").click();
  await history.getByRole("button", { name: "Add entry", exact: true }).click();
  await history.getByPlaceholder("Title", { exact: true }).fill("Synthetic history entry");
  await history.getByRole("button", { name: "Save", exact: true }).click();
  await expect(history.getByText("Synthetic history entry", { exact: true })).toBeVisible();

  const carePlan = page.locator(".pd-card").filter({ has: page.locator(".careplan-section") });
  await carePlan.locator(".pd-header-btn").click();
  await carePlan.getByRole("button", { name: "Create care plan", exact: true }).click();
  await carePlan.getByRole("button", { name: "Save", exact: true }).click();
  await carePlan.getByRole("button", { name: "Save", exact: true }).click();
  await expect(history.locator(".history-item")).toHaveCount(2);

  await page.getByRole("button", { name: "Start Treatment", exact: true }).click();
  await expect(page).toHaveURL(/\/treatment\?patientId=synthetic-a$/);
  await page.getByPlaceholder("Type or edit the session transcription here.").fill("Synthetic treatment for Alpha");
  await page.getByRole("button", { name: "Save visit note", exact: true }).click();
  await expect(page).toHaveURL(/\/patients\/synthetic-a$/);
  await history.locator(".pd-header-btn").click();
  await expect(history.getByText("Synthetic treatment for Alpha", { exact: true })).toBeVisible();
  await expect(history.locator(".history-item")).toHaveCount(3);
  await details.locator(".pd-header-btn").click();
  await expect(details.getByText("0503333333", { exact: true })).toBeVisible();

  await page.locator('a.sidebar-link[href="/patients"]').click();
  await page.locator(".patient-row").filter({ hasText: "Synthetic Beta" }).click();
  await expect(page).toHaveURL(/\/patients\/synthetic-b$/);
  await expect(page.getByRole("heading", { name: "Synthetic Beta", exact: true })).toBeVisible();
  await history.locator(".pd-header-btn").click();
  await expect(history.locator(".history-item")).toHaveCount(0);
  await details.locator(".pd-header-btn").click();
  await expect(details.getByText("0502222222", { exact: true })).toBeVisible();
  await expect(page.getByText("Synthetic treatment for Alpha", { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

async function readSavedPatientState(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("medicalcare_local", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("kv", "readonly");
      const store = tx.objectStore("kv");
      const records = store.get("patients_v1");
      const pending = store.get("patients_pending_v1:synthetic-owner:therapist");
      tx.oncomplete = () => { db.close(); resolve({ patients: records.result, journal: pending.result }); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }));
}

test("an open mobile patient record saves without network and survives reconnect and reload", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
    localStorage.setItem("mc_therapistId", "synthetic-owner");
    localStorage.setItem("mc_role", "therapist");
    localStorage.setItem("mc_ui_lang", "en");
    localStorage.setItem("patients", JSON.stringify([
      { idNumber: "synthetic-a", firstName: "Synthetic", lastName: "Alpha", phone: "0501111111", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
    ]));
  });
  await page.goto(baseURL + "/patients/synthetic-a");
  const details = page.locator(".pd-card").filter({ has: page.locator(".pd-title", { hasText: /^Patient details$/ }) });
  await details.locator(".pd-header-btn").click();
  await context.setOffline(true);
  try {
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await details.getByText("0501111111", { exact: true }).click();
    await details.locator('input[type="tel"]').fill("0503333333");
    await details.locator('input[type="tel"]').blur();
    await expect(page.getByText("Offline - waiting for cloud sync.", { exact: true })).toBeVisible();
    await expect.poll(async () => {
      const state = await readSavedPatientState(page);
      return state.journal?.entries.find(entry => entry.patient.idNumber === "synthetic-a")?.patient.phone;
    }).toBe("0503333333");
  } finally {
    await context.setOffline(false);
  }
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  // This synthetic build has no cloud credentials. Reconnection cannot
  // falsely claim that data was uploaded; the durable journal must remain.
  await expect(page.getByText("Waiting for cloud sync…", { exact: true })).toBeVisible();
  await page.reload();
  await details.locator(".pd-header-btn").click();
  await expect(details.getByText("0503333333", { exact: true })).toBeVisible();
  const saved = await readSavedPatientState(page);
  expect(saved.patients).toEqual([expect.objectContaining({ phone: "0503333333" })]);
  expect(saved.journal.entries).toEqual([expect.objectContaining({ patient: expect.objectContaining({ phone: "0503333333" }) })]);
});

test("encrypted archive restores missing data and preserves a newer unsynced edit after reopening", async ({ page, context }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const passphrase = "synthetic-recovery-test-only";
  const seed = [
    { id: "record-a", idNumber: "synthetic-a", firstName: "Synthetic", lastName: "Alpha", phone: "0501111111", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
    { id: "record-b", idNumber: "synthetic-b", firstName: "Synthetic", lastName: "Beta", phone: "0502222222", therapistId: "synthetic-owner", history: [{ id: "synthetic-note", type: "note", title: "Synthetic recovery note", date: "2026-12-01" }], reports: [], carePlans: [] },
  ];
  await page.addInitScript(records => {
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
    localStorage.setItem("mc_therapistId", "synthetic-owner");
    localStorage.setItem("mc_role", "therapist");
    localStorage.setItem("mc_ui_lang", "en");
    localStorage.setItem("patients", JSON.stringify(records));
  }, seed);
  await page.goto(baseURL + "/settings");
  await expect(page.getByText("Local checkpoint available", { exact: true })).toBeVisible();
  await page.getByLabel("Backup passphrase (at least 16 characters)").fill(passphrase);
  await page.getByLabel("Confirm passphrase for export").fill(passphrase);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Create encrypted backup file" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^MaddCare-backup-\d{4}-\d{2}-\d{2}\.encrypted\.json$/);
  const archivePath = await download.path();
  expect(archivePath).toBeTruthy();

  // All remote requests are blocked by the test fixture. Edit after exporting
  // so the archive intentionally contains an older copy of Alpha.
  await page.goto(baseURL + "/patients/synthetic-a");
  const details = page.locator(".pd-card").filter({ has: page.locator(".pd-title", { hasText: /^Patient details$/ }) });
  await details.locator(".pd-header-btn").click();
  await details.getByText("0501111111", { exact: true }).click();
  await details.locator('input[type="tel"]').fill("0503333333");
  await details.locator('input[type="tel"]').blur();
  await expect.poll(async () => {
    const state = await readSavedPatientState(page);
    return state.journal?.entries.find(entry => entry.patient.idNumber === "synthetic-a")?.patient.phone;
  }).toBe("0503333333");
  await page.close();

  // Deliberately simulate the loss of Beta ONLY in this isolated synthetic
  // browser database, after the app has been closed.
  const recovery = await context.newPage();
  recovery.on("pageerror", error => errors.push(error.message));
  await recovery.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === baseURL ? route.continue() : route.abort();
  });
  // Load an empty same-origin document; the application must not be running
  // while we simulate damage to the local cache.
  await recovery.route(baseURL + "/synthetic-recovery-fixture", route => route.fulfill({
    status: 200, contentType: "text/html", body: "<!doctype html><title>Synthetic recovery fixture</title>",
  }));
  await recovery.goto(baseURL + "/synthetic-recovery-fixture");
  await recovery.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("medicalcare_local", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("kv", "readwrite");
      const store = tx.objectStore("kv");
      const request = store.get("patients_v1");
      request.onsuccess = () => {
        store.put(request.result.filter(p => p.idNumber !== "synthetic-b"), "patients_v1");
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }));
  await recovery.goto(baseURL + "/settings");
  await expect(recovery.getByText("Local checkpoint available", { exact: true })).toBeVisible();
  const damagedState = await readSavedPatientState(recovery);
  expect(damagedState.patients.map(p => p.idNumber)).toEqual(["synthetic-a"]);
  await recovery.getByLabel("Select archive to verify recovery").setInputFiles(archivePath);

  // Verification alone does not modify any local clinical data.
  await recovery.getByLabel("Backup passphrase (at least 16 characters)").fill(passphrase);
  await recovery.getByRole("button", { name: "Verify archive without changing data" }).click();
  await expect(recovery.getByText(/Archive verified: .*2 records\. No system data was changed\./)).toBeVisible();
  expect((await readSavedPatientState(recovery)).patients).toEqual(damagedState.patients);

  // The recovery result must remain visible after the application rerenders.
  await recovery.getByLabel("Backup passphrase (at least 16 characters)").fill(passphrase);
  recovery.once("dialog", dialog => dialog.accept());
  await recovery.getByRole("button", { name: "Recover missing records only" }).click();
  await expect(recovery.getByText("Local recovery complete: 1 added, 1 unchanged. No data sent to the cloud.", { exact: true })).toBeVisible();
  await expect.poll(async () => {
    const state = await readSavedPatientState(recovery);
    return state.journal?.entries.map(entry => ({ id: entry.patient.idNumber, phone: entry.patient.phone, recoveryOnly: entry.recoveryOnly === true }));
  }).toEqual(expect.arrayContaining([
    { id: "synthetic-a", phone: "0503333333", recoveryOnly: false },
    { id: "synthetic-b", phone: "0502222222", recoveryOnly: true },
  ]));
  await recovery.reload();
  await expect(recovery.getByText("Local checkpoint available", { exact: true })).toBeVisible();
  await recovery.goto(baseURL + "/patients");
  await expect(recovery.locator(".patient-row")).toHaveCount(2);
  const saved = await readSavedPatientState(recovery);
  expect(saved.patients).toEqual(expect.arrayContaining([
    expect.objectContaining({ idNumber: "synthetic-a", phone: "0503333333" }),
    expect.objectContaining({ idNumber: "synthetic-b", history: [expect.objectContaining({ id: "synthetic-note", title: "Synthetic recovery note" })] }),
  ]));
  expect(saved.journal.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ patient: expect.objectContaining({ idNumber: "synthetic-a", phone: "0503333333" }) }),
    expect.objectContaining({ recoveryOnly: true, patient: expect.objectContaining({ idNumber: "synthetic-b" }) }),
  ]));
  expect(errors).toEqual([]);
});


test("phone and tablet calendar keep selected appointment day and cleared time empty", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
    localStorage.setItem("mc_therapistId", "synthetic-owner");
    localStorage.setItem("mc_role", "therapist");
    localStorage.setItem("mc_ui_lang", "en");
    localStorage.setItem("patients", JSON.stringify([]));
  });
  for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }]) {
    await page.setViewportSize(viewport);
    await page.goto(baseURL + "/data/appointment");
    await expect(page.locator(".fc-timeGridDay-view")).toBeVisible();
    const date = page.getByLabel("Choose date", { exact: true });
    await date.fill("2027-01-12");
    await expect(date).toHaveValue("2027-01-12");
    await page.getByRole("button", { name: /add appointment/i }).click();
    const start = page.locator("#mc-appointment-start");
    await expect(start).toHaveValue("2027-01-12T09:00");
    await start.fill("");
    await expect(start).toHaveValue("");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(start).toHaveCount(0);
  }
});

for (const language of ["en", "he"]) {
  test(`calendar notifications stay inside a narrow phone viewport (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript((lang) => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([]));
    }, language);
    await page.goto(baseURL + "/data/appointment");
    const bell = page.locator(".mc-bell-button");
    await expect(bell).toBeVisible();
    const touch = await bell.boundingBox();
    expect(touch.width).toBeGreaterThanOrEqual(44);
    expect(touch.height).toBeGreaterThanOrEqual(44);
    await bell.click();
    const dialog = page.locator(".mc-notifications-popover");
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(321);
    await bell.click();
    await expect(dialog).toHaveCount(0);
  });
}

test("privacy consent checkbox follows language direction on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(baseURL);
  const checkbox = page.getByRole("checkbox");
  const labelText = page.locator(".privacy-gate-checkbox-text");

  for (const language of ["English", "עברית", "English"]) {
    const rtl = language === "עברית";
    await page.getByRole("button", { name: language, exact: true }).click();
    await expect(page.locator(".privacy-gate-page")).toHaveAttribute("dir", rtl ? "rtl" : "ltr");
    await expect(checkbox).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.locator(".privacy-gate-point").first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14);
    for (const selector of [".privacy-gate-lang-btn", ".privacy-gate-continue", ".privacy-gate-exit"]) {
      const control = await page.locator(selector).first().boundingBox();
      expect(control.height).toBeGreaterThanOrEqual(44);
    }
    const box = await checkbox.boundingBox();
    const text = await labelText.boundingBox();
    expect(box).not.toBeNull();
    expect(text).not.toBeNull();
    if (rtl) {
      expect(box.x).toBeGreaterThanOrEqual(text.x + text.width);
    } else {
      expect(box.x + box.width).toBeLessThanOrEqual(text.x);
    }
  }

  const proceed = page.getByRole("button", { name: "Continue to Login" });
  await expect(proceed).toBeDisabled();
  await checkbox.check();
  await expect(proceed).toBeEnabled();
});

test("mobile login stays within viewport and localizes errors and password controls", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(baseURL);
  await page.getByRole("button", { name: "עברית", exact: true }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "המשך למסך התחברות" }).click();
  await expect(page.locator(".login-page")).toHaveAttribute("dir", "rtl");
  const password = page.locator("#login_id_number");
  await expect(password).toHaveAttribute("type", "password");
  const toggle = page.getByRole("button", { name: "הצגת סיסמה" });
  await expect(toggle).toBeVisible();
  const touch = await toggle.boundingBox();
  expect(touch.width).toBeGreaterThanOrEqual(44);
  expect(touch.height).toBeGreaterThanOrEqual(44);
  await toggle.click();
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "הסתרת סיסמה" }).click();
  await page.locator("#login_full_name").fill("synthetic-nonexistent");
  await password.fill("synthetic-invalid");
  await page.getByRole("button", { name: "כניסה", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("שם המשתמש או הסיסמה אינם נכונים.");
  await page.getByRole("button", { name: "English", exact: true }).click();
  await expect(page.locator(".login-page")).toHaveAttribute("dir", "ltr");
  await expect(page.getByRole("alert")).toHaveText("Username or password is incorrect.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("sign out clears display identity and blocks protected routes", async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("synthetic-login-seeded")) return;
    sessionStorage.setItem("synthetic-login-seeded", "1");
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
    localStorage.setItem("mc_therapistId", "synthetic-owner");
    localStorage.setItem("mc_role", "therapist");
    localStorage.setItem("mc_therapistName", "Synthetic therapist");
    localStorage.setItem("mc_ui_lang", "en");
  });
  await page.goto(baseURL + "/dashboard");
  await expect(page.locator(".sidebar-user-name")).toHaveText("Synthetic therapist");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem("mc_therapistName"))).toBeNull();
  await page.goto(baseURL + "/patients");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator("#login_full_name")).toBeVisible();
});

// Real browser regression for the new session recovery and navigation guards.
// The built app is synthetic-only and beforeEach blocks all external traffic.
for (const language of ["en", "he"]) {
  test(`mobile treatment draft isolation, recovery and offline save (${language})`, async ({ page, context }) => {
    const he = language === "he";
    const labels = {
      startTreatment: he ? "התחל טיפול" : "Start Treatment",
      startSession: he ? "התחל מפגש" : "Start Session",
      changePatient: he ? "החלף מטופל" : "Change patient",
      source: he ? "התמלול המקורי" : "Original transcription",
      save: he ? "שמירת סיכום ביקור" : "Save visit note",
      record: he ? "התחלת הקלטה" : "Start audio recording",
      recovered: he ? "טיוטת הטיפול שוחזרה מהסשן הפתוח. יש לבדוק אותה לפני השמירה." : "Unsaved draft recovered from this open session. Review before saving.",
    };
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(lang => {
      if (sessionStorage.getItem("fixture-treatment-seeded")) return;
      sessionStorage.setItem("fixture-treatment-seeded", "1");
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { id: "fixture-a", idNumber: "synthetic-a", firstName: "Synthetic", lastName: "Alpha", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
        { id: "fixture-b", idNumber: "synthetic-b", firstName: "Synthetic", lastName: "Beta", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
      ]));
    }, language);

    await page.goto(baseURL + "/patients/synthetic-a");
    await page.getByRole("button", { name: labels.startTreatment, exact: true }).click();
    await expect(page).toHaveURL(/\/treatment\?patientId=synthetic-a$/);
    await expect(page.locator("html")).toHaveAttribute("dir", he ? "rtl" : "ltr");
    const source = page.getByLabel(labels.source, { exact: true });
    await expect(source).toHaveAttribute("dir", "auto");
    const recordButton = page.getByRole("button", { name: labels.record, exact: true });
    await expect(recordButton).toBeVisible();
    expect((await recordButton.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const alphaNote = he ? "טיוטת דמה אלפא: כאב שמאל 3/10" : "Synthetic Alpha draft: left pain 3/10";
    const betaNote = he ? "טיוטת דמה בטא" : "Synthetic Beta draft";
    await source.fill(alphaNote);
    page.once("dialog", dialog => dialog.dismiss());
    await page.getByRole("button", { name: labels.changePatient, exact: true }).click();
    await expect(source).toHaveValue(alphaNote);
    await expect(page).toHaveURL(/patientId=synthetic-a$/);

    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: labels.changePatient, exact: true }).click();
    await page.locator(".treatment-item").filter({ hasText: "Synthetic Beta" })
      .getByRole("button", { name: labels.startSession, exact: true }).click();
    await expect(source).toHaveValue("");
    await source.fill(betaNote);
    // Browser back is a same-document navigation, so recovery (not a native
    // beforeunload prompt) protects the draft while this app remains open.
    await page.goBack();
    await page.locator(".treatment-item").filter({ hasText: "Synthetic Alpha" })
      .getByRole("button", { name: labels.startSession, exact: true }).click();
    await expect(source).toHaveValue(alphaNote);
    await expect(page.getByText(labels.recovered, { exact: true })).toBeVisible();

    await context.setOffline(true);
    try {
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      await page.getByRole("button", { name: labels.save, exact: true }).click();
      await expect(page).toHaveURL(/\/patients\/synthetic-a$/);
      await expect.poll(async () => {
        const state = await readSavedPatientState(page);
        const a = state.patients?.find(p => p.idNumber === "synthetic-a");
        const b = state.patients?.find(p => p.idNumber === "synthetic-b");
        return { a: a?.history?.map(h => h.summary), b: b?.history?.length };
      }).toEqual({ a: [alphaNote], b: 0 });
    } finally {
      await context.setOffline(false);
    }
    // The committed note survives reload and the saved draft is not resurrected.
    await page.reload();
    const history = page.locator(".pd-card").filter({ has: page.locator(".patient-history-card") });
    await history.locator(".pd-header-btn").click();
    await expect(history.getByText(alphaNote, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: labels.startTreatment, exact: true }).click();
    await expect(source).toHaveValue("");
    expect(errors).toEqual([]);
  });
}

test("encrypted treatment checkpoint survives reload and is removed after saving the visit", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("fixture-checkpoint-seeded")) return;
    sessionStorage.setItem("fixture-checkpoint-seeded", "1");
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
    localStorage.setItem("mc_therapistId", "synthetic-owner");
    localStorage.setItem("mc_role", "therapist");
    localStorage.setItem("mc_ui_lang", "en");
    localStorage.setItem("patients", JSON.stringify([
      { id: "fixture-checkpoint-a", idNumber: "synthetic-checkpoint-a", firstName: "Synthetic", lastName: "Alpha", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
      { id: "fixture-checkpoint-b", idNumber: "synthetic-checkpoint-b", firstName: "Synthetic", lastName: "Beta", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
    ]));
  });
  const note = "Synthetic checkpoint note";
  const password = "synthetic-test-password-123";
  const source = page.getByLabel("Original transcription", { exact: true });
  const secret = page.getByLabel("Draft password (at least 16 characters)");
  const openCheckpoint = async () => { await page.getByText("Encrypted draft on this device", { exact: true }).click(); };
  await page.goto(baseURL + "/treatment?patientId=synthetic-checkpoint-a");
  await source.fill(note);
  await openCheckpoint();
  await secret.fill(password);
  await page.getByRole("button", { name: "Save encrypted draft", exact: true }).click();
  await expect(page.getByText("Encrypted draft saved on this device. This is not a saved visit.", { exact: true })).toBeVisible();
  await expect(secret).toHaveValue("");
  // Verify the actual store holds only the encrypted envelope and revision.
  const stored = await page.evaluate(async () => new Promise((resolve, reject) => {
    const request = indexedDB.open("maddcare-encrypted-drafts-v1", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("drafts", "readonly");
      const entries = tx.objectStore("drafts").getAll();
      entries.onsuccess = () => resolve(entries.result);
      entries.onerror = () => reject(entries.error);
      tx.oncomplete = () => db.close();
    };
  }));
  expect(stored).toHaveLength(1);
  expect(JSON.stringify(stored)).not.toContain(note);
  expect(JSON.stringify(stored)).not.toContain(password);
  expect(JSON.stringify(stored)).not.toContain("synthetic-checkpoint-a");
  page.once("dialog", dialog => dialog.accept());
  await page.reload();
  await expect(source).toHaveValue("");
  await page.goto(baseURL + "/treatment?patientId=synthetic-checkpoint-b");
  await expect(source).toHaveValue("");
  await openCheckpoint();
  await secret.fill(password);
  await page.getByRole("button", { name: "Restore encrypted draft", exact: true }).click();
  await expect(page.getByText("No encrypted draft found for this patient on this device.", { exact: true })).toBeVisible();
  await page.goto(baseURL + "/treatment?patientId=synthetic-checkpoint-a");
  await expect(source).toHaveValue("");
  await openCheckpoint();
  await secret.fill("wrong-synthetic-password");
  await page.getByRole("button", { name: "Restore encrypted draft", exact: true }).click();
  await expect(page.getByText(/Encrypted draft operation failed/)).toBeVisible();
  await expect(source).toHaveValue("");
  await secret.fill(password);
  await page.getByRole("button", { name: "Restore encrypted draft", exact: true }).click();
  await expect(source).toHaveValue(note);
  await expect(page.getByText("Encrypted draft restored. Review before saving the visit.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save visit note", exact: true }).click();
  await expect(page).toHaveURL(/\/patients\/synthetic-checkpoint-a$/);
  await expect.poll(async () => {
    const result = await readSavedPatientState(page);
    return result.patients?.find(p => p.idNumber === "synthetic-checkpoint-a")?.history?.map(h => h.summary);
  }).toEqual([note]);
  await page.getByRole("button", { name: "Start Treatment", exact: true }).click();
  await expect(source).toHaveValue("");
  await openCheckpoint();
  await secret.fill(password);
  await page.getByRole("button", { name: "Restore encrypted draft", exact: true }).click();
  await expect(page.getByText("No encrypted draft found for this patient on this device.", { exact: true })).toBeVisible();
  await expect(source).toHaveValue("");
});

test("encrypted treatment checkpoint recovers recording bytes after the original local copy is removed", async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("fixture-audio-checkpoint-seeded")) {
      sessionStorage.setItem("fixture-audio-checkpoint-seeded", "1");
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", "en");
      localStorage.setItem("patients", JSON.stringify([
        { id: "fixture-audio-patient", idNumber: "synthetic-audio-patient", firstName: "Synthetic", lastName: "Audio", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
      ]));
    }
    // A synthetic silent WAV, no actual microphone or personal recording.
    const bytes = new Uint8Array(2048);
    const view = new DataView(bytes.buffer);
    const ascii = (offset, text) => [...text].forEach((c, i) => { bytes[offset + i] = c.charCodeAt(0); });
    ascii(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); ascii(8, "WAVE"); ascii(12, "fmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    ascii(36, "data"); view.setUint32(40, bytes.length - 44, true);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
    window.MediaRecorder = class {
      static isTypeSupported() { return false; }
      constructor(stream) { this.stream = stream; this.mimeType = "audio/wav"; }
      start() {}
      stop() {
        this.ondataavailable?.({ data: new Blob([bytes], { type: "audio/wav" }) });
        this.onstop?.();
      }
    };
  });
  const password = "synthetic-audio-password-123";
  await page.goto(baseURL + "/treatment?patientId=synthetic-audio-patient");
  await page.getByRole("button", { name: "Start audio recording", exact: true }).click();
  await page.getByRole("button", { name: "Stop audio recording", exact: true }).click();
  await expect(page.getByText("Recording saved on this device.", { exact: true })).toBeVisible();
  await page.getByText("Encrypted draft on this device", { exact: true }).click();
  await page.getByLabel("Draft password (at least 16 characters)").fill(password);
  await page.getByRole("button", { name: "Save encrypted draft", exact: true }).click();
  await expect(page.getByText("Encrypted draft saved on this device. This is not a saved visit.", { exact: true })).toBeVisible();

  const original = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("medicalcare-db", 1);
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    const records = await new Promise((resolve, reject) => {
      const tx = db.transaction("audio", "readonly");
      const req = tx.objectStore("audio").getAll();
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    if (records.length !== 1 || records[0].patientKey !== "synthetic-audio-patient") throw new Error("Unexpected fixture media");
    const data = Array.from(new Uint8Array(await records[0].blob.arrayBuffer()));
    await new Promise((resolve, reject) => {
      const tx = db.transaction("audio", "readwrite");
      tx.objectStore("audio").clear(); // Isolated browser contains only the verified synthetic recording.
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    db.close();
    return data;
  });
  page.once("dialog", dialog => dialog.accept());
  await page.reload();
  await page.getByText("Encrypted draft on this device", { exact: true }).click();
  await page.getByLabel("Draft password (at least 16 characters)").fill(password);
  await page.getByRole("button", { name: "Restore encrypted draft", exact: true }).click();
  await expect(page.getByText("Encrypted draft restored. Review before saving the visit.", { exact: true })).toBeVisible();
  await expect(page.locator("audio")).toHaveAttribute("src", /^blob:/);
  const restored = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("medicalcare-db", 1);
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction("audio", "readonly");
      const req = tx.objectStore("audio").getAll();
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    db.close();
    if (result.length !== 1 || result[0].patientKey !== "synthetic-audio-patient") throw new Error("Unexpected recovered media");
    return Array.from(new Uint8Array(await result[0].blob.arrayBuffer()));
  });
  expect(restored).toEqual(original);
  await page.getByRole("button", { name: "Save visit note", exact: true }).click();
  await expect(page).toHaveURL(/\/patients\/synthetic-audio-patient$/);
  await expect.poll(async () => {
    const result = await readSavedPatientState(page);
    return result.patients?.find(p => p.idNumber === "synthetic-audio-patient")?.history?.map(h => Boolean(h.audioData));
  }).toEqual([true]);
});

for (const language of ["en", "he"]) {
  test(`long synthetic contact fields fit a 320px patient record (${language})`, async ({ page }) => {
    const email = "synthetic-contact-" + "long".repeat(12) + "@example.invalid";
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(({ lang, email }) => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-contact", firstName: "Synthetic", lastName: "Contact",
          therapistId: "synthetic-owner", email, history: [], reports: [], carePlans: [] },
      ]));
    }, { lang: language, email });
    await page.goto(baseURL + "/patients/synthetic-contact");
    const title = language === "he" ? /^פרטי מטופל$/ : /^Patient details$/;
    const details = page.locator(".pd-card").filter({ has: page.locator(".pd-title", { hasText: title }) });
    await details.locator(".pd-header-btn").click();
    const button = details.getByRole("button", { name: email, exact: true });
    await expect(button).toBeVisible();
    await expect(button).toHaveCSS("overflow-wrap", "anywhere");
    const box = await button.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(321);
    await button.click();
    const input = details.locator("input.inline-input");
    await expect(input).toHaveValue(email);
    await expect(input).toHaveCSS("font-size", "16px");
    const editor = await input.boundingBox();
    expect(editor.height).toBeGreaterThanOrEqual(44);
    expect(editor.x).toBeGreaterThanOrEqual(0);
    expect(editor.x + editor.width).toBeLessThanOrEqual(321);
    await input.blur();
    await expect(button).toBeVisible();
  });
}

for (const language of ["en", "he"]) {
  test(`patient directory actions remain available on a 320px phone (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(lang => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-directory", firstName: "Synthetic", lastName: "Directory",
          therapistId: "synthetic-owner", phone: "0500000000", history: [], reports: [], carePlans: [] },
      ]));
    }, language);
    await page.goto(baseURL + "/patients");
    const row = page.locator(".patient-row");
    await expect(row).toHaveCount(1);
    const search = page.locator(".patients-search-input");
    await expect(search).toHaveCSS("font-size", "16px");
    const dir = language === "he" ? "rtl" : "ltr";
    await expect(search).toHaveCSS("direction", dir);
    await search.fill("not-a-fixture");
    await expect(row).toHaveCount(0);
    await search.fill("Synthetic");
    await expect(row).toHaveCount(1);
    for (const button of await row.locator(".patient-action-btn").all()) {
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(321);
    }
    page.once("dialog", async dialog => { expect(dialog.message()).toContain("synthetic-directory"); await dialog.dismiss(); });
    await row.getByRole("button", { name: language === "he" ? "מחק" : "Delete", exact: true }).click();
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: language === "he" ? "ערוך" : "Edit", exact: true }).click();
    await expect(page.locator(".patient-form")).toBeVisible();
    await expect(page).toHaveURL(/\/patients$/);
    await page.locator(".form-cancel-btn").click();
    await expect(page.locator(".patient-form")).toHaveCount(0);
    await row.locator("button.patient-cell-name").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/patients\/synthetic-directory$/);
  });
}

for (const language of ["en", "he"]) {
  test(`patient record shortcuts open the correct section on a narrow phone (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(lang => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-quick-a", firstName: "Synthetic", lastName: "Quick A", therapistId: "synthetic-owner",
          history: [{ id: "synthetic-note", title: "Fixture note", type: "note", date: "2026-12-01" }], reports: [], carePlans: [] },
        { idNumber: "synthetic-quick-b", firstName: "Synthetic", lastName: "Quick B", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
      ]));
    }, language);
    await page.goto(baseURL + "/patients/synthetic-quick-a");
    const shortcuts = page.locator(".pd-section-shortcuts");
    const names = language === "he" ? ["היסטוריה", "תוכנית טיפול", "דוחות"] : ["History", "Care plan", "Reports"];
    const header = name => page.locator(".pd-header-btn").filter({ has: page.locator(".pd-title", { hasText: new RegExp("^" + name + "$") }) });
    for (const name of names) {
      const shortcut = shortcuts.getByRole("button", { name, exact: true });
      const bounds = await shortcut.boundingBox();
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(321);
      await shortcut.click();
      await expect(header(name)).toHaveAttribute("aria-expanded", "true");
      await expect(header(name)).toBeFocused();
      if (name === names[0]) await page.locator(".history-select-circle").check();
    }
    await expect(page.locator(".history-select-circle")).toBeChecked();
    await expect(header(names[0])).toHaveAttribute("aria-expanded", "true");
    await header(names[0]).click();
    await expect(header(names[0])).toHaveAttribute("aria-expanded", "false");
    await shortcuts.getByRole("button", { name: names[0], exact: true }).click();
    await expect(header(names[0])).toHaveAttribute("aria-expanded", "true");
    await expect(page).toHaveURL(/\/patients\/synthetic-quick-a$/);
    await page.locator(".pd-close-btn").click();
    await expect(page).toHaveURL(/\/patients$/);
    await page.locator(".patient-row").filter({ hasText: "Synthetic Quick B" }).locator("button.patient-cell-name").click();
    await expect(page).toHaveURL(/\/patients\/synthetic-quick-b$/);
    for (const name of names) await expect(header(name)).toHaveAttribute("aria-expanded", "false");
  });
}

for (const language of ["en", "he"]) {
  test(`history mobile filters and deletion confirmation (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(lang => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-history", firstName: "Synthetic", lastName: "History",
          therapistId: "synthetic-owner", history: [
            { id: "synthetic-legacy", type: "care plan", title: "Fixture plan", date: "2026-12-01" },
            { id: "synthetic-note", type: "note", title: "Fixture note", date: "2026-12-02" }
          ], reports: [], carePlans: [] },
      ]));
    }, language);
    await page.goto(baseURL + "/patients/synthetic-history");
    await page.locator(".pd-section-shortcuts").getByRole("button", { name: language === "he" ? "היסטוריה" : "History", exact: true }).click();
    const history = page.locator(".patient-history-card");
    await history.locator(".history-filter-select").selectOption("careplan");
    await expect(history.locator(".history-item")).toHaveCount(1);
    await expect(history.getByText("Fixture plan")).toBeVisible();
    const row = history.locator(".history-item");
    for (const control of await row.locator(".history-selection-target, .history-icon-btn").all()) {
      const box = await control.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(321);
    }
    page.once("dialog", async dialog => { expect(dialog.message()).toContain("Fixture plan"); await dialog.dismiss(); });
    await row.locator(".history-icon-btn.danger").click();
    await expect(history.getByText("Fixture plan")).toBeVisible();
    await history.locator(".history-search-input").fill("not-a-fixture");
    await expect(history.getByRole("status")).toBeVisible();
    await history.getByRole("button", { name: language === "he" ? "נקה סינון" : "Clear filters" }).click();
    await expect(history.locator(".history-item")).toHaveCount(2);
  });
}

for (const language of ["en", "he"]) {
  test(`treatment patient selection and note controls fit a narrow phone (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(lang => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-long-patient-identifier", firstName: "Synthetic", lastName: "LongName".repeat(5),
          therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
      ]));
    }, language);
    await page.goto(baseURL + "/treatment");
    const search = page.locator(".treatment-search-input");
    await expect(search).toHaveCSS("font-size", "16px");
    await expect(page.locator(".treatment-item-name")).toHaveCSS("white-space", "normal");
    await search.fill("synthetic-long");
    const start = page.locator(".treatment-start-btn");
    let bounds = await start.boundingBox();
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(321);
    await start.click();
    const source = page.locator("#record-source-text");
    await expect(source).toBeVisible();
    await source.fill("Synthetic unsaved clinical text");
    page.once("dialog", dialog => dialog.dismiss());
    await page.locator(".record-clear-btn").first().click();
    await expect(source).toHaveValue("Synthetic unsaved clinical text");
    for (const control of await page.locator(".record-controls-row button, .transcription-block .record-footer-buttons button").all()) {
      bounds = await control.boundingBox();
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(321);
    }
  });
}

for (const language of ["en", "he"]) {
  test(`care plan goal editor fits a narrow phone (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addInitScript(lang => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-care", firstName: "Synthetic", lastName: "Care", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [],
          carePlanDraft: { id: "synthetic-plan", title: "Synthetic plan", exercises: [], goals: [
            { id: "synthetic-goal", title: "SyntheticGoal".repeat(8), status: "In progress", notes: "FixtureNote".repeat(12) }
          ] } },
      ]));
    }, language);
    await page.goto(baseURL + "/patients/synthetic-care");
    await page.locator(".pd-section-shortcuts").getByRole("button", { name: language === "he" ? "תוכנית טיפול" : "Care plan", exact: true }).click();
    const goals = page.locator(".careplan-goals");
    await expect(goals.locator("[data-status='In progress']")).toHaveText(language === "he" ? "בתהליך" : "In progress");
    const row = goals.locator(".careplan-goal-item");
    for (const control of await row.locator("button").all()) {
      const box = await control.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(321);
    }
    await row.getByRole("button", { name: language === "he" ? "ערוך" : "Edit" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("input").first()).toHaveCSS("font-size", "16px");
    const bounds = await dialog.locator(".careplan-goals-modal").boundingBox();
    expect(bounds.height).toBeLessThanOrEqual(608);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(321);
    await dialog.locator("textarea").fill("Synthetic changed note");
    await dialog.getByRole("button", { name: language === "he" ? "שמור שינויים" : "Save changes" }).click();
    await expect(row.getByText("Synthetic changed note")).toBeVisible();
    page.once("dialog", d => d.dismiss());
    await row.getByRole("button", { name: language === "he" ? "מחק" : "Delete" }).click();
    await expect(row).toHaveCount(1);
  });
}

for (const language of ["en", "he"]) {
  test(`care plan exercise editor fits a narrow phone (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addInitScript(lang => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-exercise", firstName: "Synthetic", lastName: "Exercise", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [],
          carePlanDraft: { id: "synthetic-plan", title: "Synthetic plan", goals: [], exercises: [
            { id: "synthetic-ex", name: "SyntheticExercise".repeat(8), frequency: "3x/week", instructions: "FixtureInstruction".repeat(10), durationMin: 2.5 }
          ] } },
      ]));
    }, language);
    await page.goto(baseURL + "/patients/synthetic-exercise");
    await page.locator(".pd-section-shortcuts").getByRole("button", { name: language === "he" ? "תוכנית טיפול" : "Care plan", exact: true }).click();
    const row = page.locator(".careplan-exercise-item");
    await expect(row.getByText(language === "he" ? "משך: 2.5 דקות" : "Duration: 2.5 min")).toBeVisible();
    for (const control of await row.locator("button").all()) {
      const box = await control.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(321);
    }
    await row.getByRole("button", { name: language === "he" ? "ערוך" : "Edit" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("input").first()).toHaveCSS("font-size", "16px");
    const bounds = await dialog.locator(".careplan-modal").boundingBox();
    expect(bounds.height).toBeLessThanOrEqual(608);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(321);
    await dialog.locator("textarea").fill("Synthetic revised instructions");
    await dialog.getByRole("button", { name: language === "he" ? "שמור שינויים" : "Save changes" }).click();
    await expect(row.getByText("Synthetic revised instructions")).toBeVisible();
    page.once("dialog", d => d.dismiss());
    await row.getByRole("button", { name: language === "he" ? "מחק" : "Delete" }).click();
    await expect(row).toHaveCount(1);
  });
}

for (const language of ["en", "he"]) {
  test(`reports mobile editor preserves drafts and hides identity placeholders (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(lang => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-report", firstName: "Synthetic", lastName: "Report", therapistId: "synthetic-owner", history: [], reports: [], carePlans: [] },
      ]));
    }, language);
    await page.goto(baseURL + "/patients/synthetic-report");
    await page.locator(".pd-section-shortcuts").getByRole("button", { name: language === "he" ? "דוחות" : "Reports", exact: true }).click();
    const panel = page.locator(".reports-surface");
    const header = panel.locator(".reports-textarea-patient");
    const draft = panel.locator("#report-ai-draft");
    await expect(header).not.toHaveAttribute("placeholder", /synthetic-report|Synthetic Report/);
    await expect(header).toHaveCSS("font-size", "16px");
    await expect(draft).toHaveCSS("font-size", "16px");
    await draft.fill(language === "he" ? "טיוטת דמה" : "Synthetic draft");
    for (const button of await panel.locator("button").all()) {
      const box = await button.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(321);
    }
    page.once("dialog", d => d.dismiss());
    await panel.getByRole("button", { name: language === "he" ? "נקה" : "Clear", exact: true }).click();
    await expect(draft).not.toHaveValue("");
    const draftBeforeEmail = await draft.inputValue();
    const dialogPromise = page.waitForEvent("dialog");
    const clickPromise = panel.getByRole("button", { name: language === "he" ? "פתיחת טיוטת אימייל" : "Open email draft", exact: true }).click();
    const dialog = await dialogPromise;
    const message = dialog.message();
    const type = dialog.type();
    await dialog.dismiss();
    await clickPromise;
    expect(type).toBe("confirm");
    expect(message).toContain(language === "he" ? "ללא פרטי המטופל" : "without patient details");
    await expect(draft).toHaveValue(draftBeforeEmail);
  });
}

test("isolated multilingual print renderer retains long clinical text in a multi-page PDF", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Chromium PDF rendering");
  await page.setContent("<!doctype html><html><head></head><body></body></html>");
  const source = readFileSync(new URL("../src/utils/localReportPrint.js", import.meta.url), "utf8");
  await page.addScriptTag({ content: source.replaceAll("export function", "function") + "\nwindow.mcPrint = { populatePrintableReport, createLocalReportPrintFrame };" });
  const fixture = { lang: "he", date: "01/12/2026", header: "פרטי דמה בלבד", metrics: ["Selected records: 1 / 2"],
    report: "הערת דמה 5/10\nEnglish fixture <img src='https://example.invalid/fixture'>\n" +
      Array.from({ length: 120 }, (_, i) => "שורת דמה " + (i + 1) + " - Synthetic line " + (i + 1)).join("\n") };
  const result = await page.evaluate(data => {
    const frame = window.mcPrint.createLocalReportPrintFrame(document, data);
    const element = document.querySelector("iframe");
    const doc = element.contentDocument;
    const info = { dir: doc.documentElement.dir, images: doc.querySelectorAll("img").length,
      last: doc.querySelector("section:last-child p:last-child").textContent, sandbox: element.getAttribute("sandbox") };
    element.contentWindow.dispatchEvent(new element.contentWindow.Event("afterprint"));
    info.disposed = !document.querySelector("iframe");
    frame.dispose();
    window.mcPrint.populatePrintableReport(document, data);
    return info;
  }, fixture);
  expect(result).toEqual({ dir: "rtl", images: 0, last: "שורת דמה 120 - Synthetic line 120", sandbox: "allow-same-origin allow-modals", disposed: true });
  const bytes = await page.pdf({ preferCSSPageSize: true });
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBeGreaterThan(1);
});

for (const language of ["en", "he"]) {
  test(`recorded goal tracking fits a narrow phone and distinguishes saved status (${language})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.addInitScript(lang => {
      localStorage.setItem("mc_logged_in", "1");
      localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
      localStorage.setItem("mc_therapistId", "synthetic-owner");
      localStorage.setItem("mc_role", "therapist");
      localStorage.setItem("mc_ui_lang", lang);
      localStorage.setItem("patients", JSON.stringify([
        { idNumber: "synthetic-progress", firstName: "Synthetic", lastName: "Progress", therapistId: "synthetic-owner", history: [], reports: [],
          carePlanDraft: { id: "a", goals: [{ id: "g", title: "SyntheticGoal".repeat(8), status: "Achieved" }], exercises: [] },
          carePlans: [{ id: "a", title: "Synthetic saved plan", date: "2026-12-01T12:00:00Z", draft: { goals: [{ id: "g", status: "In progress" }] } }]
        }
      ]));
    }, language);
    await page.goto(baseURL + "/patients/synthetic-progress");
    await page.locator(".pd-section-shortcuts").getByRole("button", { name: language === "he" ? "תוכנית טיפול" : "Care plan", exact: true }).click();
    const panel = page.locator(".care-progress");
    await expect(panel).toBeVisible();
    await expect(panel.getByText(language === "he" ? "בתהליך → הושג" : "In progress → Achieved", { exact: true })).toBeVisible();
    const summary = panel.locator("summary");
    const bounds = await summary.boundingBox();
    expect(bounds.height).toBeGreaterThanOrEqual(44);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(321);
    await summary.click();
    await expect(panel.getByText("Synthetic saved plan")).toBeVisible();
  });
}
