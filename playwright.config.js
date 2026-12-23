import { defineConfig } from "playwright/test";

export default defineConfig({
  testDir: "./tests/e2e/playwright",
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: "http://127.0.0.1:3199",
    headless: true,
    screenshot: "only-on-failure",
    trace: "on-first-retry",
  },
  webServer: {
    command: "bun server.js",
    url: "http://127.0.0.1:3199/healthz",
    reuseExistingServer: true,
    timeout: 30_000,
    env: {
      NODE_ENV: "development",
      PORT: "3199",
      HOST: "127.0.0.1",
      DATABASE_PATH: process.env.DATABASE_PATH || "./data/e2e.db",
      DOCUMENT_ENCRYPTION_KEY: "a1".repeat(32),
      SEED_DEMO: "1",
      AUTH_RATE_MAX: "500",
      RATE_LIMIT_MAX: "5000",
      MEDITRACE_DISABLE_DOTENV: "1",
      DEMO_LOGIN_ENABLED: "true",
      GEMINI_API_KEY: "",
    },
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});