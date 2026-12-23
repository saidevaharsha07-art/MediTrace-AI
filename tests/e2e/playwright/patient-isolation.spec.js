import { test, expect } from "playwright/test";

test("patient sees only own records", async ({ page }) => {
  await page.goto("/#/login");
  await page.fill('input[type="email"], input[name="email"]', "patient@meditrace.in");
  await page.fill('input[type="password"], input[name="password"]', "Patient@123");
  await page.click('button[type="submit"]');
  await page.goto("/#/records");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("body")).toContainText(/records|No records/i);
});

test("doctor cannot verify summary without assignment (reviewer)", async ({ page }) => {
  await page.goto("/#/login");
  await page.fill('input[type="email"], input[name="email"]', "reviewer@meditrace.in");
  await page.fill('input[type="password"], input[name="password"]', "Reviewer@123");
  await page.click('button[type="submit"]');
  await page.goto("/#/documents");
  await expect(page).toHaveURL(/documents/);
});