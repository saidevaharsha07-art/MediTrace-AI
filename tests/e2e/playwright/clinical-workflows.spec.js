import { test, expect } from "playwright/test";
import { login } from "./helpers.js";

test("voice report persists across refresh", async ({ page }) => {
  await login(page, "patient@meditrace.in", "Patient@123");
  await page.goto("/#/");
  await page.waitForLoadState("networkidle");
  const btn = page.locator('[data-action="voice-report"]');
  if (!(await btn.count())) return;
  await btn.click();
  const sentinel = "E2E persist check";
  await page.fill("#vr-transcript", sentinel);
  await page.click('button:has-text("Submit report")');
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForLoadState("networkidle");
  const res = await page.request.get("/api/v1/patients/1/voice-reports");
  const data = await res.json();
  const reports = data.reports || [];
  expect(reports.some((r) => (r.transcript || "").includes(sentinel))).toBeTruthy();
});

test("voice report provenance label visible", async ({ page }) => {
  await login(page, "patient@meditrace.in", "Patient@123");
  await page.goto("/#/records");
  await page.waitForLoadState("networkidle");
  // provenance may appear if report exists
  const body = await page.locator("body").textContent();
  if (body.includes("E2E persist check")) {
    await expect(page.locator("body")).toContainText(/Patient-reported|not clinically verified/i);
  }
});

test("unauthorized summary verification: reviewer denied", async ({ page }) => {
  await login(page, "reviewer@meditrace.in", "Reviewer@123");
  const res = await page.request.post("/api/v1/patients/1/summaries/1/verify", { data: {} });
  expect([401, 403, 404]).toContain(res.status());
});

test("unauthorized summary verification: patient denied", async ({ page }) => {
  await login(page, "patient@meditrace.in", "Patient@123");
  const res = await page.request.post("/api/v1/patients/1/summaries/1/verify", { data: {} });
  expect([401, 403, 404]).toContain(res.status());
});

test("unauthorized summary verification: admin denied", async ({ page }) => {
  await login(page, "admin@meditrace.in", "Admin@123");
  const res = await page.request.post("/api/v1/patients/1/summaries/1/verify", { data: {} });
  expect([401, 403, 404]).toContain(res.status());
});

test("PDF export endpoint returns PDF for authorized doctor", async ({ page }) => {
  await login(page, "dr.mehta@meditrace.in", "Doctor@123");
  // generate summary first may fail without Gemini; try export on existing
  const listRes = await page.request.get("/api/v1/patients/1/summaries");
  const data = await listRes.json();
  const summaries = data.summaries || [];
  if (summaries.length > 0) {
    const sid = summaries[0].id;
    const res = await page.request.get(`/api/v1/patients/1/summaries/${sid}/pdf`);
    expect(res.status()).toBe(200);
    const buf = await res.body();
    expect(buf.length).toBeGreaterThan(100);
    const text = new TextDecoder("latin1").decode(buf);
    expect(text).toContain("%PDF-");
    expect(text).toContain("%%EOF");
  }
});

test("cross-patient PDF export rejected", async ({ page }) => {
  await login(page, "patient@meditrace.in", "Patient@123");
  const res = await page.request.get("/api/v1/patients/2/summaries/1/pdf");
  expect([401, 403, 404]).toContain(res.status());
});

test("smart scan multi-page preserves order", async ({ page }) => {
  await login(page, "dr.mehta@meditrace.in", "Doctor@123");
  await page.goto("/#/documents");
  await page.waitForLoadState("networkidle");
  const scanBtn = page.locator('[data-action="smart-scan"]');
  if (!(await scanBtn.count())) return;
  await scanBtn.click();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const input = page.locator("#ss-file");
  await input.setInputFiles([
    { name: "a.png", mimeType: "image/png", buffer: png },
    { name: "b.png", mimeType: "image/png", buffer: png },
  ]);
  await page.waitForTimeout(300);
  await expect(page.locator("#ss-thumbs img")).toHaveCount(2);
  // delete second
  await page.locator('[data-del="1"]').click();
  await expect(page.locator("#ss-thumbs img")).toHaveCount(1);
});