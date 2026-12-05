import path from "node:path";
import { randomBytes } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against the standalone production server that the Docker image
 * ships (`node .next/standalone/server.js`, after `npm run build`), served on port 3100
 * with its own database, so they never touch development data.
 */
const PORT = 3100;
const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgresql://hub:hub@localhost:5432/collab_hub_e2e";

/**
 * Firefox and WebKit (Safari, a large share of mobile traffic) run the account-flow, feed and phone specs. They
 * are added only with E2E_CROSS_BROWSER=1, set by the scheduled `cross-browser` workflow (which installs
 * those engines), so pull requests and local runs stay on Chromium and keep their time.
 */
const CROSS_BROWSER = process.env.E2E_CROSS_BROWSER === "1";
const crossBrowserProjects = [
  { name: "firefox", use: { ...devices["Desktop Firefox"] }, testMatch: /(auth-[\w-]+|feed-media)\.spec\.ts$/ },
  { name: "webkit", use: { ...devices["iPhone 14"] }, testMatch: /(auth-[\w-]+|feed-media|mobile)\.spec\.ts$/ },
];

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
    ...(CROSS_BROWSER ? crossBrowserProjects : []),
  ],
  webServer: {
    // Copies public and .next/static next to server.js, then starts it (see the script).
    command: "npm run start:standalone",
    // Liveness, not readiness: Playwright starts webServer before globalSetup, and globalSetup is what
    // migrates the e2e database, so /api/health/ready would answer 503 until the timeout.
    url: `http://localhost:${PORT}/api/health/live`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      PORT: String(PORT),
      // Bind like the Docker image; never inherit a machine HOSTNAME from the environment.
      HOSTNAME: "0.0.0.0",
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
      // server.js changes into .next/standalone, so a relative path would land there.
      UPLOAD_DIR: path.resolve("storage/e2e-uploads"),
      LOG_LEVEL: "warn",
      // No calls to Have I Been Pwned from tests (the bot challenge stays off: no Turnstile keys).
      PWNED_PASSWORDS_CHECK: "false",
      // Test-only: turns on /e2e-error and /e2e-auth-error, pages that fail to render on the server, for
      // tests/e2e/error-boundaries.spec.ts. Never set it on a real deployment (they are 404s without it).
      E2E_ERROR_ROUTES: "1",
    },
  },
});
