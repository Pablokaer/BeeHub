import { defineConfig, devices } from "@playwright/test";

/**
 * Smoke test of the shipped production image (Dockerfile target `runner`). Unlike playwright.config.ts it
 * starts no server and touches no database: the `Production image smoke` CI job builds the image, migrates a
 * throwaway Postgres with the `migrate` image, starts the container, and points SMOKE_BASE_URL at it.
 *   SMOKE_BASE_URL=http://localhost:3000 npm run test:smoke
 */
export default defineConfig({
  testDir: "tests/smoke",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  use: {
    baseURL: process.env.SMOKE_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
