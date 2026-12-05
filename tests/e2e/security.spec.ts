import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { account, newUserPage, query, signUpAndVerify, submitSignup, uid, L, T } from "./helpers";

test("signed-out visitors are sent to sign in for member pages", async ({ page }) => {
  await page.goto("/feed");
  await expect(page).toHaveURL(/\/login\?next=%2Ffeed/);
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/login/);
});

test("public pages work signed out and private projects stay private", async ({ page, browser }) => {
  const owner = account("priv", "Pia Private");
  const ownerPage = await newUserPage(browser);
  await signUpAndVerify(ownerPage, owner);
  const slug = `secret-${uid()}`;
  await ownerPage.goto("/projects/new");
  await L(ownerPage, "Project name").fill("Secret Lab");
  await L(ownerPage, "Project URL").fill(slug);
  await L(ownerPage, "One-line summary").fill("Internal research that should never leak publicly.");
  await L(ownerPage, "Visibility").selectOption("PRIVATE");
  await ownerPage.getByRole("button", { name: "Create project" }).click();
  await ownerPage.waitForURL(`**/p/${slug}`);

  // Proxy answers a real 404 (REL-05), and nothing about the project leaks.
  expect((await page.goto(`/p/${slug}`))?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "This page isn't available" })).toBeVisible();
  expect(await page.content()).not.toContain("never leak publicly");
  expect(await page.locator('meta[name="robots"]').evaluateAll((els) => els.map((e) => e.getAttribute("content")).join(" "))).toContain("noindex");
  await page.goto("/discover?type=projects&q=Secret");
  await expect(T(page, "No projects match these filters")).toBeVisible();
  // Non-members can't open admin pages either.
  const other = account("nosy", "Nora Nosy");
  await signUpAndVerify(page, other);
  await page.goto(`/projects/${slug}/manage`);
  await expect(page.getByRole("heading", { name: "This page isn't available" })).toBeVisible();
  expect(await page.content()).not.toContain("never leak publicly");
});

test("signup does not reveal whether an email is registered", async ({ page, browser }) => {
  const holder = account("enum", "Erin Enum");
  await signUpAndVerify(await newUserPage(browser), holder);
  const fresh = account("enumnew", "Nico New");
  await submitSignup(page, fresh);
  const newAnswer = await page.getByRole("status").filter({ hasText: "Check your inbox" }).innerText();
  await submitSignup(page, { name: "Someone Else", email: holder.email, password: "another long password" });
  const takenAnswer = await page.getByRole("status").filter({ hasText: "Check your inbox" }).innerText();
  expect(takenAnswer.replace(holder.email, "<email>")).toBe(newAnswer.replace(fresh.email, "<email>"));
  await expect(T(page, /already exists|already in use/)).toBeHidden();
  // Neither signup signed anyone in, and the holder got an email instead of a second account.
  await page.goto("/feed");
  await expect(page).toHaveURL(/\/login/);
  expect(await query(`SELECT 1 FROM "User" WHERE email = $1`, [holder.email])).toHaveLength(1);
  expect(await query(`SELECT 1 FROM "EmailOutbox" WHERE "to" = $1 AND kind = 'signup-attempt'`, [holder.email])).toHaveLength(1);
});

test("cross-site uploads are rejected", async ({ request }) => {
  const res = await request.post("/api/uploads", { headers: { origin: "https://evil.example" }, multipart: { purpose: "avatar" } });
  expect(res.status()).toBe(403);
});

/**
 * Records CSP violations two ways: the securitypolicyviolation event (init scripts run outside
 * the page's CSP) and Chrome's console report ("Refused to ..." / "[Report Only] Refused to ...").
 * Console reports are tagged with the URL they arrived on, including ones logged between visits
 * (during sign-up, for example), and reported with the next visit.
 */
async function watchCsp(page: Page) {
  const logged: string[] = [];
  page.on("console", (msg) => {
    if (/Content Security Policy/i.test(msg.text())) logged.push(`${new URL(page.url()).pathname} (console) ${msg.text()}`);
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __cspViolations: string[] };
    w.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__cspViolations.push(`${e.violatedDirective}: ${e.blockedURI || "inline"} ${e.sample}`));
  });
  /** Loads a page and returns every violation seen on it (and any console report not yet returned). */
  return async (path: string) => {
    const res = await page.goto(path);
    expect(res?.headers()["content-security-policy"], `CSP header on ${path}`).toMatch(/script-src 'self' 'nonce-[^']+'/);
    await page.waitForLoadState("load");
    // Streamed parts, hydration and lazy chunks can trip the policy after "load"; give them a moment.
    await page.waitForTimeout(750);
    const events = await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
    return [...events.map((v) => `${path} ${v}`), ...logged.splice(0)];
  };
}

test("pages run under the nonce CSP without violations, and the theme script still applies", async ({ page }) => {
  const visit = await watchCsp(page);
  for (const path of ["/", "/login", "/signup", "/privacy", "/terms", "/discover", "/opportunities", "/this-page-does-not-exist"]) {
    expect(await visit(path)).toEqual([]);
  }

  // Hydration works (the toggle is a client component) and the saved choice is applied by the
  // inline theme script, which the CSP allows by hash, before React loads.
  await visit("/discover");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByTestId("theme-toggle").filter({ visible: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await visit("/privacy")).toEqual([]);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  const me = account("csp", "Cora Policy");
  await signUpAndVerify(page, me);
  for (const path of ["/feed", "/network", "/messages", "/notifications", "/settings", "/profile/edit", `/u/${me.username}`, "/projects/new"]) {
    expect(await visit(path)).toEqual([]);
  }
});

for (const path of ["/", "/login", "/signup", "/opportunities", "/discover"]) {
  test(`no serious accessibility violations on ${path}`, async ({ page }) => {
    await page.goto(path);
    // wcag22aa adds target-size (2.5.8): every pointer target is at least 24 x 24 px or spaced apart.
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag22aa"]).analyze();
    const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
  });
}

test("browser errors are reported, scrubbed, to the same-origin endpoint only", async ({ page, request }) => {
  await page.goto("/login");
  const posted = page.waitForRequest((r) => r.url().endsWith("/api/client-errors") && r.method() === "POST");
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/client-errors"));
  await page.evaluate(() => {
    void Promise.reject(new Error("e2e boom for someone@example.com at /reset-password?token=abc123"));
  });
  const body = (await posted).postDataJSON();
  expect(body).toMatchObject({ kind: "unhandledrejection", name: "Error", section: "/login" });
  expect(body.message).toBe("e2e boom for [address] at /reset-password");
  expect((await answered).status()).toBe(204);

  const forged = await request.post("/api/client-errors", { headers: { origin: "https://evil.example" }, data: { kind: "error", name: "Error", message: "x" } });
  expect(forged.status()).toBe(403);
});
