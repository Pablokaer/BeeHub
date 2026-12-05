import { expect, test, type Page } from "@playwright/test";
import { hydrated } from "./helpers";

/**
 * LAUNCH-20: a server render failure on a public page is caught by its route group's error.tsx, so the
 * layout stays, the digest is shown as the support reference, and "Try again" re-fetches (retry), so a
 * failure that has gone away recovers. The forced-error pages exist only with E2E_ERROR_ROUTES=1
 * (playwright.config.ts); see src/components/forced-error.tsx.
 */
const cases = [
  { path: "/e2e-error", group: "(site)", layout: (page: Page) => page.getByRole("navigation", { name: "Main" }) },
  { path: "/e2e-auth-error", group: "(auth)", layout: (page: Page) => page.getByRole("link", { name: "BeeHub home" }) },
];

for (const { path, group, layout } of cases) {
  test(`${group} error boundary keeps the layout, shows the reference and retries: ${path}`, async ({ page, context, baseURL }) => {
    await page.goto(path);
    const alert = page.getByRole("alert").filter({ hasText: "Something went wrong" });
    await expect(alert).toBeVisible();
    // The segment boundary, not global-error: the route group's layout is still there.
    await expect(layout(page)).toBeVisible();
    // Server errors carry a digest in production; it is the id of the same failure in the logs and tracker.
    await expect(alert.getByText(/^Reference: \S+$/)).toBeVisible();
    // Production never sends the server error's message to the browser.
    await expect(page.getByText("Forced render error")).toHaveCount(0);

    // The cause goes away: retry() fetches the segment again from the server (reset() would not).
    await context.addCookies([{ name: "e2e_error_recover", value: "1", url: baseURL! }]);
    const button = alert.getByRole("button", { name: "Try again" });
    await hydrated(button);
    await button.click();
    await expect(page.getByText("Recovered after retry")).toBeVisible();
    await expect(alert).toHaveCount(0);
    await expect(layout(page)).toBeVisible();
  });
}
