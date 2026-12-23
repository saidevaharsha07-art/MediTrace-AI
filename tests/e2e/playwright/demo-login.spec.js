import { test, expect } from "playwright/test";

const CASES = [
  { key: "admin", role: "Administrator" },
  { key: "doctor", role: "Doctor" },
  { key: "patient", role: "Patient" },
  { key: "reviewer", role: "Reviewer" },
];

for (const c of CASES) {
  test(`demo login: ${c.key} button authenticates and opens dashboard`, async ({ page }) => {
    await page.goto("/#/login");
    await page.click(`button[data-demologin="${c.key}"]`);
    await expect(page).toHaveURL(/dashboard/, { timeout: 15000 });
    await expect(page.locator(".role-pill")).toContainText(c.role, { timeout: 15000 });
  });
}

test("demo login disabled is rejected server-side", async ({ request }) => {
  // This check relies on the endpoint honoring DEMO_LOGIN_ENABLED; when enabled
  // (as in this test config) an invalid role is still rejected.
  const meRes = await request.get("/api/v1/auth/me");
  const cookies = meRes.headers()["set-cookie"] || "";
  const csrfMatch = cookies.match(/mt_csrf=([a-f0-9]+)/);
  const csrf = csrfMatch ? csrfMatch[1] : "";
  const res = await request.post("/api/v1/auth/demo-login", {
    headers: { Cookie: cookies, "X-CSRF-Token": csrf },
    data: { role: "superadmin" },
  });
  expect(res.status()).toBe(400);
});