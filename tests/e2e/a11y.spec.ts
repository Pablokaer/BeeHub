import { expect, test, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { account, newUserPage, signUpAndVerify, uid, L, type TestAccount } from "./helpers";
import { THEME_STORAGE_KEY, type Theme } from "../../src/components/shell/theme";

/**
 * axe on the signed-out pages and the main signed-in pages, in the day and night themes (QA-06).
 * The full sweep (every route, 360 px, keyboard, ARIA snapshots) runs nightly instead:
 * docs/audit/a11y, .github/workflows/nightly.yml.
 *
 * Fails on serious and critical violations of WCAG 2.0/2.1 A and AA and WCAG 2.2 AA
 * (which adds target-size). Moderate and minor findings are left to the nightly report.
 *
 * Known failures fixed by an open PR are excluded per page and per rule only, never globally;
 * list them in KNOWN with a TODO naming the issue so the entry is removed when it merges.
 */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const THEMES: Theme[] = ["light", "dark"];

/** Page path pattern → axe rule ids to skip there. Empty: no exclusions yet. */
const KNOWN: { path: RegExp; rules: string[]; todo: string }[] = [
  // Example: { path: /^\/feed$/, rules: ["target-size"], todo: "TODO(#67): remove when the focus-ring PR merges" },
];

/**
 * The theme is a per-browser choice in localStorage (src/components/shell/theme.ts), applied
 * to <html data-theme> before first paint; prefers-color-scheme alone does not switch it.
 * Both are set so the page and any matchMedia check agree.
 */
async function themedPage(browser: Browser, theme: Theme, storageState?: BrowserContextOptions["storageState"]) {
  const ctx = await browser.newContext({ colorScheme: theme, ...(storageState === undefined ? {} : { storageState }) });
  await ctx.addInitScript(([key, value]) => localStorage.setItem(key, value), [THEME_STORAGE_KEY, theme] as const);
  return ctx.newPage();
}

async function expectNoSeriousViolations(page: Page, path: string, theme: Theme) {
  await page.goto(path);
  await page.waitForLoadState("load");
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator("main").first()).toBeVisible();
  // Let streamed Suspense boundaries resolve; pages that poll never go fully idle.
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);

  const disabled = KNOWN.filter((k) => k.path.test(path)).flatMap((k) => k.rules);
  const builder = new AxeBuilder({ page }).withTags(AXE_TAGS);
  if (disabled.length) builder.disableRules(disabled);
  const results = await builder.analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`), `${path} (${theme})`).toEqual([]);
}

test.describe("signed out", () => {
  for (const theme of THEMES) {
    for (const path of ["/", "/login", "/signup", "/opportunities", "/discover"]) {
      test(`no serious accessibility violations on ${path} (${theme})`, async ({ browser }) => {
        const page = await themedPage(browser, theme);
        await expectNoSeriousViolations(page, path, theme);
        await page.context().close();
      });
    }
  }
});

test.describe("signed in", () => {
  let viewer: TestAccount;
  let storage: Awaited<ReturnType<BrowserContext["storageState"]>>;
  let projectSlug: string;
  let conversationPath: string;

  /**
   * One member with a post, a public project, a conversation and a notification, so the pages
   * render their populated states rather than only empty ones.
   */
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    const page = await newUserPage(browser);
    viewer = account("axe", "Ava Axe");
    await signUpAndVerify(page, viewer);

    await L(page, "Post text").click();
    await L(page, "Post text").fill("Checking the feed with axe in both themes.");
    await page.getByRole("button", { name: "Post", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Posted." }).first()).toBeVisible();

    projectSlug = `axe-${uid()}`;
    await page.goto("/projects/new");
    await L(page, "Project name").fill("Axe Garden");
    await L(page, "Project URL").fill(projectSlug);
    await L(page, "One-line summary").fill("A public project used by the accessibility checks.");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.waitForURL(`**/p/${projectSlug}`);

    // Someone else starts a conversation: the viewer gets a thread and a NEW_MESSAGE notification.
    const otherPage = await newUserPage(browser);
    const other = account("axo", "Oto Other");
    await signUpAndVerify(otherPage, other);
    await otherPage.goto(`/u/${viewer.username}`);
    await otherPage.getByRole("button", { name: "Message", exact: true }).click();
    await otherPage.waitForURL(/\/messages\/[a-z0-9]+$/);
    conversationPath = new URL(otherPage.url()).pathname;
    await L(otherPage, "Message", { exact: true }).fill("Hi Ava, is the garden open to beginners?");
    await otherPage.getByRole("button", { name: "Send" }).click();
    await expect(otherPage.getByText("is the garden open to beginners?").first()).toBeVisible();
    await otherPage.context().close();

    storage = await page.context().storageState();
    await page.context().close();
  });

  const pages: { name: string; path: () => string }[] = [
    { name: "feed", path: () => "/feed" },
    { name: "own profile", path: () => `/u/${viewer.username}` },
    { name: "project", path: () => `/p/${projectSlug}` },
    { name: "messages list", path: () => "/messages" },
    { name: "conversation", path: () => conversationPath },
    { name: "notifications", path: () => "/notifications" },
    { name: "settings", path: () => "/settings" },
    { name: "search", path: () => "/discover?q=garden" },
  ];

  for (const theme of THEMES) {
    for (const p of pages) {
      test(`no serious accessibility violations on ${p.name} (${theme})`, async ({ browser }) => {
        const page = await themedPage(browser, theme, storage);
        await expectNoSeriousViolations(page, p.path(), theme);
        await page.context().close();
      });
    }
  }
});
