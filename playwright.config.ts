import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against the standalone production server that the Docker image
 * ships (`node .next/standalone/server.js`, after `npm run build`), served on port 3100
 * with its own database, so they never touch development data.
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
    // Copies public and .next/static next to server.js, then starts it (see the script).
    command: "npm run start:standalone",
    // Only checks that the database answers (`SELECT 1`), so it is ready before
    // globalSetup applies the migrations.
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      PORT: String(PORT),
      // Bind like the Docker image; never inherit a machine HOSTNAME from the environment.
      HOSTNAME: "0.0.0.0",
      DATABASE_URL: E2E_DATABASE_URL,
      APP_URL: `http://localhost:${PORT}`,
      RATE_LIMIT_MULTIPLIER: "100",
      // server.js changes into .next/standalone, so a relative path would land there.
      UPLOAD_DIR: path.resolve("storage/e2e-uploads"),
      LOG_LEVEL: "warn",
    },
  },
});
