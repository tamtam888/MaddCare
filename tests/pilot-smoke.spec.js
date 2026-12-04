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
