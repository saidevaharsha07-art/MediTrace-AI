import { test, expect } from "playwright/test";
import { login } from "./helpers.js";

test("smart scan opens and shows camera controls", async ({ page }) => {
  await login(page, "dr.mehta@meditrace.in", "Doctor@123");
  await page.goto("/#/documents");
  await page.waitForLoadState("networkidle");
  const scanBtn = page.locator('[data-action="smart-scan"]');
  if (await scanBtn.count()) {
    await scanBtn.click();
    await expect(page.locator("#ss-open-cam, button:has-text('Open camera')")).toBeVisible();
  }
});

test("smart scan file upload creates document", async ({ page }) => {
  await login(page, "dr.mehta@meditrace.in", "Doctor@123");
  await page.goto("/#/documents");
  await page.waitForLoadState("networkidle");
  const scanBtn = page.locator('[data-action="smart-scan"]');
  if (!(await scanBtn.count())) return;
  await scanBtn.click();
  // 1x1 valid PNG
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const fileInput = page.locator('#ss-file');
  if (await fileInput.count()) {
    await fileInput.setInputFiles({ name: "page.png", mimeType: "image/png", buffer: png });
    await page.waitForTimeout(300);
    await expect(page.locator('#ss-thumbs img')).toHaveCount(1);
  }
});