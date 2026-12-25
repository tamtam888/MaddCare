import { test, expect } from "@playwright/test";

test("isolated demo opens without credentials and preserves fictional patient notes", async ({ page }) => {
  const base = "http://127.0.0.1:4173";
  const outbound = [];
  page.on("request", request => {
    if (!request.url().startsWith(base)) outbound.push(request.url());
  });
  await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base);
  await expect(page.getByText(/OFFLINE DEMO/)).toBeVisible();
  await page.getByRole("button", { name: "English", exact: true }).click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue to Login" }).click();
  await page.getByRole("button", { name: "Enter demo" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto(base + "/patients");
  await expect(page.locator(".patient-row")).toHaveCount(2);
  await page.locator(".patient-row").filter({ hasText: "Demo Alpha" }).click();
  await page.getByRole("button", { name: "Start Treatment", exact: true }).click();
  await page.getByPlaceholder("Type or edit the session transcription here.").fill("Synthetic visit note only");
  await expect(page.getByRole("button", { name: "Start audio recording" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Start dictation" })).toBeDisabled();
  await page.getByRole("button", { name: "Save visit note", exact: true }).click();
  await expect(page).toHaveURL(/\/patients\/demo-001$/);
  await page.reload();
  const history = page.locator(".pd-card").filter({ has: page.locator(".patient-history-card") });
  await history.locator(".pd-header-btn").click();
  await expect(history.getByText("Synthetic visit note only", { exact: true })).toBeVisible();
  expect(outbound).toEqual([]);
});
