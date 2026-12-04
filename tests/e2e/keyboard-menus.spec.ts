import { expect, test } from "@playwright/test";
import { account, expectToast, hydrated, signUpAndVerify, L } from "./helpers";

// Menus follow the menu button pattern: focus moves into the menu on open, arrow keys move
// between items, and Escape, a choice or a dialog closing returns focus to the trigger (A11Y-07).

test("the account, share and post options menus work from the keyboard", async ({ page }) => {
  const a = account("kbm", "Mia Menus");
  await signUpAndVerify(page, a);
  await page.goto("/feed");
  await L(page, "Post text").click();
  await L(page, "Post text").fill(`Keyboard menus ${Date.now()}`);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expectToast(page, "Posted.");
  await page.goto("/feed?mode=latest");

  // Account menu: Enter opens it on the first item; arrows, Home and End move; Escape returns focus.
  const accountMenu = page.getByRole("button", { name: `Account menu for ${a.name}` });
  await hydrated(accountMenu);
  await accountMenu.press("Enter");
  const menu = page.getByRole("menu", { name: `Account menu for ${a.name}` });
  await expect(accountMenu).toHaveAttribute("aria-expanded", "true");
  await expect(menu.getByRole("menuitem", { name: "View profile" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Edit profile" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "View profile" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(menu.getByRole("menuitem", { name: "View profile" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(accountMenu).toBeFocused();

  // ArrowUp opens it on the last item; Tab closes it and leaves the menu.
  await accountMenu.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu).toBeHidden();
  await expect(accountMenu).not.toBeFocused();

  // Focus moving elsewhere closes it.
  await accountMenu.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "View profile" })).toBeFocused();
  await L(page, "Post text").focus();
  await expect(menu).toBeHidden();

  // Share menu (portalled to <body>): focus goes into it, and Tab continues after the trigger, not at the end of the page.
  const post = page.getByRole("article", { name: `Post by ${a.name}` }).first();
  const share = post.getByRole("button", { name: "Share options" });
  await hydrated(share);
  await share.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Share now" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(post.getByRole("button", { name: "Save", exact: true })).toBeFocused();

  await share.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Share now" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(share).toBeFocused();

  // Choosing "Share with your thoughts…" opens the dialog; closing it returns focus to the trigger.
  await share.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Share now" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Share with your thoughts…" })).toBeFocused();
  await page.keyboard.press("Enter");
  const quote = page.getByRole("dialog", { name: "Share with your thoughts" });
  await expect(quote.getByLabel("Your message")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(quote).toBeHidden();
  await expect(share).toBeFocused();

  // Post options: Escape returns focus; "Delete post" keeps focus as it turns into "Confirm delete".
  const options = post.getByRole("button", { name: "Post options" });
  await hydrated(options);
  await options.press("Enter");
  const optionsMenu = page.getByRole("menu", { name: "Post options" });
  await expect(optionsMenu.getByRole("menuitem", { name: "Delete post" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(optionsMenu.getByRole("menuitem", { name: "Confirm delete" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(optionsMenu).toBeHidden();
  await expect(options).toBeFocused();

  // "Report post" opens the report dialog; closing it returns focus to "Post options".
  await options.press("ArrowUp");
  await expect(optionsMenu.getByRole("menuitem", { name: "Report post" })).toBeFocused();
  await page.keyboard.press("Enter");
  const report = page.getByRole("dialog", { name: "Report" });
  await expect(report).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(report).toBeHidden();
  await expect(options).toBeFocused();
});
