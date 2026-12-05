import { expect, test, type Locator } from "@playwright/test";
import { account, signUpAndVerify } from "./helpers";

// People who turn animations off get none, and keyboard and screen-reader users land on the
// new page's content after a client-side navigation (A11Y-11).

async function hydrated(control: Locator) {
  await expect.poll(() => control.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true);
}

/** Describes the focused element as "h1", "main" or the tag/text of anything else. */
const focused = (control: Locator) =>
  control.page().evaluate(() => {
    const el = document.activeElement;
    const main = document.getElementById("main");
    if (el === main) return "main";
    if (el?.tagName === "H1" && main?.contains(el)) return "h1";
    return `${el?.tagName.toLowerCase()}:${el?.textContent?.trim()}`;
  });

test("reduced motion stops spinners and transitions", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/login");
  const style = await page.evaluate(() => {
    const el = document.createElement("span");
    el.className = "animate-spin transition-colors";
    document.body.append(el);
    const s = getComputedStyle(el);
    return { animation: parseFloat(s.animationDuration), count: s.animationIterationCount, transition: parseFloat(s.transitionDuration) };
  });
  expect(style.animation).toBeLessThan(0.001);
  expect(style.count).toBe("1");
  expect(style.transition).toBeLessThan(0.001);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  const spinning = await page.evaluate(() => getComputedStyle(document.querySelector(".animate-spin")!).animationIterationCount);
  expect(spinning).toBe("infinite");
});

test("client navigation moves focus to the new page, but not off a persistent tab", async ({ page }) => {
  await signUpAndVerify(page, account("rf", "Rafa Focus"));
  await page.goto("/feed");

  // A header link lives outside main: after it navigates, focus starts at the new content.
  const notifications = page.getByRole("link", { name: /^Notifications/ }).first();
  await hydrated(notifications);
  await notifications.press("Enter");
  await expect(page).toHaveURL(/\/notifications$/);
  await expect.poll(() => focused(notifications)).toMatch(/^(h1|main)$/);

  // A settings tab survives the navigation inside main, so focus stays on it.
  await page.goto("/settings");
  // Scoped to the settings tabs: the footer also has a "Privacy" link (the policy page).
  const privacy = page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Privacy", exact: true });
  await hydrated(privacy);
  await privacy.press("Enter");
  await expect(page).toHaveURL(/\/settings\/privacy$/);
  await expect(privacy).toBeFocused();
});
