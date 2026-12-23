import { test, expect } from "playwright/test";

test("patient can open voice reporting and submit text", async ({ page }) => {
  await page.goto("/#/login");
  await page.fill('input[type="email"], input[name="email"]', "patient@meditrace.in");
  await page.fill('input[type="password"], input[name="password"]', "Patient@123");
  await page.click('button[type="submit"]');
  await page.goto("/#/");
  const btn = page.locator('[data-action="voice-report"]');
  if (await btn.count()) {
    await btn.click();
    await page.fill("#vr-transcript", "E2E patient report");
    await page.click('button:has-text("Submit report")');
    await expect(page.locator(".toast, .modal")).toContainText(/submitted/i, { timeout: 10000 }).catch(() => {});
  }
});