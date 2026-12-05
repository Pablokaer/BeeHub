import { expect, test } from "@playwright/test";
import { account, expectToast, hydrated, newUserPage, query, signUpAndVerify, L, T } from "./helpers";

// Report and block from inside a conversation (LAUNCH-09): a received message can be reported and
// then shows up in /moderation, and the header menu reports or blocks the other member from the
// keyboard (menu button pattern, focus back on the trigger after the dialog or the block).

test("a member reports a message and blocks the sender from the thread; a moderator sees the report", async ({ page, browser }) => {
  const ana = account("saf-ana", "Ana Sender");
  await signUpAndVerify(page, ana);
  const bo = account("saf-bo", "Bo Receiver");
  const b = await newUserPage(browser);
  await signUpAndVerify(b, bo);

  // Ana writes to Bo (members accept messages from everyone by default).
  const spam = `Buy cheap followers now ${Date.now()}`;
  await page.goto(`/u/${bo.username}`);
  await page.getByRole("button", { name: "Message" }).filter({ visible: true }).click();
  await page.waitForURL(/\/messages\/[a-z0-9]+$/);
  const thread = new URL(page.url()).pathname;
  await L(page, "Message", { exact: true }).fill(spam);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(T(page, spam)).toBeVisible();
  // The sender gets no report button on their own message.
  await expect(page.getByRole("button", { name: /^Report message from/ })).toHaveCount(0);

  // Bo reports the received message; the dialog closes and focus returns to its button.
  await b.goto(thread);
  await expect(T(b, spam)).toBeVisible();
  const reportMessage = b.getByRole("button", { name: new RegExp(`^Report message from ${ana.name} sent at`) }).filter({ visible: true });
  await hydrated(reportMessage);
  await reportMessage.click();
  const dialog = b.getByRole("dialog", { name: "Report" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Details").fill("Unsolicited advertising in my inbox");
  await dialog.getByRole("button", { name: "Send report" }).click();
  await expectToast(b, "Thanks. Our moderators will review this report.");
  await expect(dialog).toBeHidden();
  await expect(reportMessage).toBeFocused();

  // Header menu from the keyboard: Enter opens it on "Report <name>", which opens the report dialog;
  // Escape closes the dialog and focus goes back to the trigger.
  const options = b.getByRole("button", { name: "Conversation options" });
  await hydrated(options);
  await options.press("Enter");
  const menu = b.getByRole("menu", { name: "Conversation options" });
  await expect(menu.getByRole("menuitem", { name: `Report ${ana.name}` })).toBeFocused();
  await b.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await b.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(options).toBeFocused();

  // Block takes a second step on the same item; focus stays on it, then returns to the trigger.
  await options.press("Enter");
  await b.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: `Block ${ana.name}` })).toBeFocused();
  await b.keyboard.press("Enter");
  await expect(menu.getByRole("menuitem", { name: "Confirm block" })).toBeFocused();
  await b.keyboard.press("Enter");
  // The report toast may still be showing in the same live region, so match without anchoring.
  await expectToast(b, "Blocked. They can't message you or see your profile.");
  await expect(T(b, `You blocked ${ana.name}. Unblock them in Settings to message again.`)).toBeVisible();
  await expect(L(b, "Message", { exact: true })).toHaveCount(0);
  await expect(options).toBeFocused();
  // Reporting stays available after a block; blocking again isn't offered.
  await options.press("Enter");
  await expect(menu.getByRole("menuitem", { name: `Report ${ana.name}` })).toBeFocused();
  await expect(menu.getByRole("menuitem", { name: `Block ${ana.name}` })).toHaveCount(0);
  await b.keyboard.press("Escape");
  await expect(reportMessage).toBeVisible();

  // Ana's side of the thread is closed too, without being told who blocked whom.
  await page.goto(thread);
  await expect(T(page, "You can't reply to this conversation.")).toBeVisible();
  await expect(L(page, "Message", { exact: true })).toHaveCount(0);

  // A moderator (promoted and given a fresh second factor directly in the test database) sees the
  // report with its context: who wrote to whom, the message and the reporter's details.
  const mod = account("saf-mod", "Mo Moderator");
  const m = await newUserPage(browser);
  await signUpAndVerify(m, mod);
  await query(`UPDATE "User" SET role = 'MODERATOR' WHERE email = $1`, [mod.email]);
  await query(
    `INSERT INTO "TwoFactor" ("userId", secret, "enabledAt", "updatedAt") SELECT id, 'e2e-placeholder-not-a-secret', now(), now() FROM "User" WHERE email = $1`,
    [mod.email],
  );
  await query(`UPDATE "Session" SET "twoFactorVerifiedAt" = now() WHERE "userId" = (SELECT id FROM "User" WHERE email = $1)`, [mod.email]);
  await m.goto("/moderation");
  const report = m.getByRole("listitem").filter({ hasText: spam });
  await expect(report).toContainText(`Private message from @${ana.username} to @${bo.username}`);
  await expect(report).toBeVisible();
  await expect(report).toContainText("Unsolicited advertising in my inbox");
  await expect(report).toContainText(`reported by @${bo.username}`);
});
