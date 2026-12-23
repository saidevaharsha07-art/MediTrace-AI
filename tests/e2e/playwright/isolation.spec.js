import { test, expect } from "playwright/test";
import { login } from "./helpers.js";

test("patient cannot access another patient records via API", async ({ page }) => {
  await login(page, "patient@meditrace.in", "Patient@123");
  // patient's own id is 1 in seed; try id 2
  const res = await page.request.get("/api/v1/patients/2/voice-reports");
  expect([401, 403, 404]).toContain(res.status());
});

test("patient cannot access another patient summary via API", async ({ page }) => {
  await login(page, "patient@meditrace.in", "Patient@123");
  const res = await page.request.get("/api/v1/patients/2/summaries");
  expect([401, 403, 404]).toContain(res.status());
});

test("unauthorized verification rejected for reviewer", async ({ page }) => {
  await login(page, "reviewer@meditrace.in", "Reviewer@123");
  const res = await page.request.post("/api/v1/patients/1/summaries/1/verify", { data: {} });
  expect([401, 403, 404]).toContain(res.status());
});

test("unauthorized verification rejected for patient", async ({ page }) => {
  await login(page, "patient@meditrace.in", "Patient@123");
  const res = await page.request.post("/api/v1/patients/1/summaries/1/verify", { data: {} });
  expect([401, 403, 404]).toContain(res.status());
});

test("unauthorized verification rejected for admin", async ({ page }) => {
  await login(page, "admin@meditrace.in", "Admin@123");
  const res = await page.request.post("/api/v1/patients/1/summaries/1/verify", { data: {} });
  expect([401, 403, 404]).toContain(res.status());
});