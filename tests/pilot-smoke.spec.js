import { test, expect } from "@playwright/test";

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
  await page.getByRole("button", { name: "Save transcription", exact: true }).click();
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
