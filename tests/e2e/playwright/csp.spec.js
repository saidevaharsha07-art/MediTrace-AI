import { test, expect } from "playwright/test";
import { login } from "./helpers.js";

test("no CSP violations on dashboard", async ({ page }) => {
  const violations = [];
  page.on("console", (msg) => {
    if (msg.text().includes("Content Security Policy")) violations.push(msg.text());
  });
  await login(page, "admin@meditrace.in", "Admin@123");
  await page.waitForLoadState("networkidle");
  expect(violations).toEqual([]);
});

test("CSP header present", async ({ page }) => {
  const res = await page.goto("/");
  const csp = res.headers()["content-security-policy"];
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
});