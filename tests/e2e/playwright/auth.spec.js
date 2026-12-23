import { test, expect } from "playwright/test";

test("admin login and dashboard", async ({ page }) => {
  await page.goto("/#/login");
  await page.fill('input[type="email"], input[name="email"]', "admin@meditrace.in");
  await page.fill('input[type="password"], input[name="password"]', "Admin@123");
  await page.click('button[type="submit"]');
  await expect(page).toHaveURL(/dashboard/);
});

test("patient cannot access admin users page", async ({ page }) => {
  await page.goto("/#/login");
  await page.fill('input[type="email"], input[name="email"]', "patient@meditrace.in");
  await page.fill('input[type="password"], input[name="password"]', "Patient@123");
  await page.click('button[type="submit"]');
  await page.goto("/#/users");
  await expect(page).not.toHaveURL(/users/);
});

test("invalid login shows error", async ({ page }) => {
  await page.goto("/#/login");
  await page.fill('input[type="email"], input[name="email"]', "admin@meditrace.in");
  await page.fill('input[type="password"], input[name="password"]', "wrong");
  await page.click('button[type="submit"]');
  await expect(page.locator(".form-error, .toast, [role=alert]")).toBeVisible({ timeout: 5000 });
});