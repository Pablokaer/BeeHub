import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// Orientation aids (A11Y-10): a descriptive title, exactly one main and one h1, and named,
// non-nested landmarks, on the public layouts and on the 404 page.
const landmarkRules = [
  "landmark-one-main",
  "landmark-no-duplicate-main",
  "landmark-main-is-top-level",
  "landmark-complementary-is-top-level",
  "landmark-unique",
  "page-has-heading-one",
];

for (const [path, title] of [
  ["/", "BeeHub"],
  ["/login", "Sign in · BeeHub"],
  ["/opportunities", "Opportunities · BeeHub"],
  ["/discover", "Discover · BeeHub"],
  ["/contact", "Contact us · BeeHub"],
  ["/posts/no-such-post", null],
  ["/no-such-page", null],
] as const) {
  test(`one main, one h1 and well-formed landmarks on ${path}`, async ({ page }) => {
    await page.goto(path);
    if (title) await expect(page).toHaveTitle(title);
    await expect(page.locator("main")).toHaveCount(1);
    // The layouts' main is a skip-link target; the 404 page keeps main's own not-found root.
    if (title) await expect(page.locator("main")).toHaveAttribute("tabindex", "-1");
    await expect(page.locator("h1")).toHaveCount(1);
    const results = await new AxeBuilder({ page }).withRules(landmarkRules).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
  });
}
