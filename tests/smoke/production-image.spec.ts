import { expect, test, type Page } from "@playwright/test";

/**
 * Runs against the production image (playwright.smoke.config.ts): pages render, client JavaScript and
 * static assets load under the production CSP, and the health probe sees a migrated database.
 */

/**
 * Collects what breaks a page that still answers 200: uncaught exceptions (failed hydration), CSP
 * violations, and same-origin requests (scripts, styles, fonts, images) that fail or answer 4xx/5xx,
 * such as a static asset missing from the image.
 */
function watchErrors(page: Page, baseURL: string | undefined) {
  const errors: string[] = [];
  const origin = new URL(baseURL ?? "http://localhost:3000").origin;
  const sameOrigin = (url: string) => new URL(url).origin === origin;
  page.on("pageerror", (e) => errors.push(`exception: ${e.message}`));
  page.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text())) errors.push(`csp: ${m.text()}`);
  });
  page.on("requestfailed", (r) => {
    if (sameOrigin(r.url())) errors.push(`failed: ${r.url()} ${r.failure()?.errorText ?? ""}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && sameOrigin(r.url())) errors.push(`${r.status()}: ${r.url()}`);
  });
  return errors;
}

/** Loads a page under the production CSP and waits for its streamed parts and lazy chunks. */
async function visit(page: Page, path: string) {
  const res = await page.goto(path);
  expect(res?.status(), `status of ${path}`).toBe(200);
  expect(res?.headers()["content-security-policy"], `CSP header on ${path}`).toMatch(/script-src 'self' 'nonce-[^']+'/);
  await page.waitForLoadState("load");
}

test("GET /api/health reports a ready app on a migrated database", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.status()).toBe(200);
  expect(await res.json()).toMatchObject({ status: "ok" });
  expect((await request.get("/api/health/live")).status()).toBe(200);
});

test("home page", async ({ page, baseURL }) => {
  const errors = watchErrors(page, baseURL);
  await visit(page, "/");
  await expect(page.getByRole("heading", { level: 1, name: /Good ideas grow/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("signup page", async ({ page, baseURL }) => {
  const errors = watchErrors(page, baseURL);
  await visit(page, "/signup");
  await expect(page).toHaveTitle(/Create your account/);
  await expect(page.getByRole("button", { name: "Create account" })).toBeVisible();
  await expect(page.getByLabel("Email").filter({ visible: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("login page", async ({ page, baseURL }) => {
  const errors = watchErrors(page, baseURL);
  await visit(page, "/login");
  await expect(page).toHaveTitle(/Sign in/);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Email").filter({ visible: true })).toBeVisible();
  expect(errors).toEqual([]);
});
