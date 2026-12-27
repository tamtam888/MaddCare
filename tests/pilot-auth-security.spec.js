import { test, expect } from "@playwright/test";

test("normal production build denies forged browser login and never loads patient cache before verification", async ({ page }) => {
  const baseURL = "http://127.0.0.1:4173";
  await page.route("**/*", route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_role", "admin");
    localStorage.setItem("mc_therapistId", "123456789");
    localStorage.setItem("mc_privacy_confidentiality_accepted_v1", "1");
    localStorage.setItem("patients", JSON.stringify([{ idNumber: "synthetic-private", firstName: "Synthetic Private" }]));
  });
  await page.goto(baseURL + "/users");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator("#login_full_name")).toHaveAttribute("type", "email");
  await expect(page.getByText("Synthetic Private")).toHaveCount(0);
  expect(await page.evaluate(async () => (await indexedDB.databases()).some(db => db.name === "medicalcare_local"))).toBe(false);
  await page.goto(baseURL + "/patients/synthetic-private");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText("Synthetic Private")).toHaveCount(0);
});
