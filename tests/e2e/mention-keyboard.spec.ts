import { expect, test, type Locator } from "@playwright/test";
import { account, newUserPage, signUpAndVerify } from "./helpers";

// The composer's @mention suggestions follow the combobox pattern, so they can be used
// with the keyboard alone and are announced to screen readers (A11Y-08).

/** Waits until React has hydrated the element (its event props are attached), so a key press runs the client handler. */
async function hydrated(control: Locator) {
  await expect.poll(() => control.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true);
}

test("a mention can be found, highlighted, dismissed and inserted with the keyboard only", async ({ page, browser }) => {
  const a = account("mkw", "Mel Writer");
  await signUpAndVerify(page, a);
  const bPage = await newUserPage(browser);
  const b = account("mkt", "Mo Mentionable");
  await signUpAndVerify(bPage, b);

  await page.goto("/feed");
  const box = page.getByRole("combobox", { name: "Post text" });
  await hydrated(box);
  await box.focus();
  await expect(box).toHaveAttribute("aria-expanded", "false");
  await box.pressSequentially(`Thanks @${b.username}`);

  // The list opens, the first option is highlighted, and the result count is announced.
  const list = page.getByRole("listbox", { name: "Mention suggestions" });
  await expect(list).toBeVisible();
  await expect(box).toHaveAttribute("aria-expanded", "true");
  await expect(box).toHaveAttribute("aria-controls", (await list.getAttribute("id"))!);
  await expect(page.getByRole("status").filter({ hasText: /\d+ suggestions? to mention/ })).toBeAttached();
  const options = list.getByRole("option");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await expect(box).toHaveAttribute("aria-activedescendant", (await options.first().getAttribute("id"))!);

  // Escape dismisses the list without changing the text; typing again reopens it.
  await box.press("Escape");
  await expect(list).toBeHidden();
  await expect(box).toHaveAttribute("aria-expanded", "false");
  await expect(box).not.toHaveAttribute("aria-activedescendant", /.+/);
  await box.press("Backspace");
  await box.press(b.username.slice(-1));
  await expect(list).toBeVisible();

  // Arrow down to the wanted person (other handles may share the prefix), then press Enter.
  const target = options.filter({ has: page.getByText(`@${b.username}`, { exact: true }) });
  for (let i = 0; i < 10 && (await target.getAttribute("aria-selected")) !== "true"; i++) await box.press("ArrowDown");
  await expect(target).toHaveAttribute("aria-selected", "true");
  await expect(box).toHaveAttribute("aria-activedescendant", (await target.getAttribute("id"))!);
  await box.press("Enter");

  // Enter inserted the mention (not a new line), closed the list and kept focus in the text.
  await expect(box).toHaveValue(`Thanks @${b.username} `);
  await expect(list).toBeHidden();
  await expect(box).toBeFocused();

  // Tab picks too, and the caret stays right after the inserted handle.
  await box.pressSequentially(`and @${b.username}`);
  await expect(list).toBeVisible();
  for (let i = 0; i < 10 && (await target.getAttribute("aria-selected")) !== "true"; i++) await box.press("ArrowDown");
  await box.press("Tab");
  await expect(box).toBeFocused();
  await box.pressSequentially("!");
  await expect(box).toHaveValue(`Thanks @${b.username} and @${b.username} !`);

  // With the list closed, Enter is an ordinary new line again.
  await expect(list).toBeHidden();
  await box.press("Enter");
  await expect(box).toHaveValue(`Thanks @${b.username} and @${b.username} !\n`);
});
