import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against a production build (`npm run build` first) served on
 * port 3100 with its own database, so they never touch development data.
 */
const PORT = 3100;
const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgresql://hub:hub@localhost:5432/collab_hub_e2e";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: /mobile\.spec/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /mobile\.spec/ },
  ],
  webServer: {
    command: `npx next start -p ${PORT}`,
    // Liveness, not readiness: Playwright starts webServer before globalSetup, and globalSetup is what
    // migrates the e2e database, so /api/health/ready would answer 503 until the timeout.
    url: `http://localhost:${PORT}/api/health/live`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      DATABASE_URL: E2E_DATABASE_URL,
      APP_URL: `http://localhost:${PORT}`,
      RATE_LIMIT_MULTIPLIER: "100",
      TRUSTED_PROXY_HOPS: "0",
      // Production mode requires a generated key for TOTP secrets at rest (placeholders are refused): a fresh
      // one per run, as nothing enrolled in the e2e database has to stay readable across runs.
      TWO_FACTOR_ENCRYPTION_KEY: process.env.TWO_FACTOR_ENCRYPTION_KEY ?? randomBytes(32).toString("base64"),
      // Production mode refuses to start without SMTP; e2e reads mail from the outbox instead.
      MAIL_TRANSPORT: "log",
      // No worker process in e2e: background jobs (mention, follower and match notifications) run
      // in the request right after they are committed, so the next page already shows them.
      JOBS_INLINE: "1",
      UPLOAD_DIR: "./storage/e2e-uploads",
      LOG_LEVEL: "warn",
    },
  },
});
