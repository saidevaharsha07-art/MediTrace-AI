import { test, expect, devices } from "playwright/test";
import { login } from "./helpers.js";

const viewports = [
  { name: "desktop", size: { width: 1440, height: 900 } },
  { name: "laptop", size: { width: 1366, height: 768 } },
  { name: "tablet", size: { width: 768, height: 1024 } },
  { name: "mobile", size: { width: 390, height: 844 } },
];

for (const vp of viewports) {
  test(`dashboard renders at ${vp.name}`, async ({ page }) => {
    await page.setViewportSize(vp.size);
    await login(page, "admin@meditrace.in", "Admin@123");
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    expect(overflow).toBeFalsy();
  });
}