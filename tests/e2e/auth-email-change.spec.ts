import { expect, test } from "@playwright/test";
import { account, expectToast, issueEmailedToken, L, query, signIn, submitLogin, signUpAndVerify, T, uid } from "./helpers";

test("an email change is confirmed from the new address, and the notice to the old one reverts it and secures the account", async ({ page }) => {
  const a = account("mail", "Milo Mail");
  await signUpAndVerify(page, a);
  const oldEmail = a.email;
  const newEmail = `mail-new-${uid()}@e2e.test`;

  // Requesting the change keeps the current address until the new one is confirmed.
  await page.goto("/settings");
  const form = page.locator("form").filter({ has: page.getByLabel("New email") });
  await form.getByLabel("New email").fill(newEmail);
  await form.getByLabel("Current password").fill(a.password);
  await form.getByRole("button", { name: "Change email" }).click();
  await expect(T(page, `Check ${newEmail} for a confirmation link`)).toBeVisible();
  await expect(T(page, `Changing to ${newEmail}`)).toBeVisible();

  // Both links are issued now (before the confirmation, while the account still has the old address).
  const confirm = await issueEmailedToken(oldEmail, "email-change-confirm", newEmail, "EMAIL_CHANGE", newEmail);
  const revert = await issueEmailedToken(oldEmail, "email-change-notice", oldEmail, "EMAIL_REVERT", oldEmail);

  await page.goto(`/confirm-email-change?token=${confirm}`);
  await page.getByRole("button", { name: "Use this email" }).click();
  // This browser stays signed in.
  await page.waitForURL(/\/settings/);
  await expectToast(page, "Email changed");
  await expect(T(page, newEmail)).toBeVisible();
  const [changed] = await query<{ email: string; pendingEmail: string | null }>(`SELECT email, "pendingEmail" FROM "User" WHERE email = $1`, [newEmail]);
  expect(changed).toEqual({ email: newEmail, pendingEmail: null });

  // "Didn't change your email?": the old address takes the account back, every session ends and the
  // password is cleared, so whoever made the change can't sign in with it.
  await page.goto(`/revert-email-change?token=${revert}`);
  await page.getByRole("button", { name: "Secure my account" }).click();
  await page.waitForURL(/\/login/);
  await expectToast(page, `We sent a link to ${oldEmail} to set a new password`);
  const [reverted] = await query<{ email: string; hasPassword: boolean }>(
    `SELECT email, "passwordHash" IS NOT NULL AS "hasPassword" FROM "User" WHERE email = $1`,
    [oldEmail],
  );
  expect(reverted).toEqual({ email: oldEmail, hasPassword: false });
  await page.goto("/feed");
  await expect(page).toHaveURL(/\/login/);
  await submitLogin(page, newEmail, a.password);
  await expect(T(page, "Incorrect email or password.")).toBeVisible();
  await submitLogin(page, oldEmail, a.password);
  await expect(T(page, "Incorrect email or password.")).toBeVisible();

  // The owner sets a new password from the link sent to the restored address.
  const reset = await issueEmailedToken(oldEmail, "password-reset", oldEmail, "PASSWORD_RESET");
  await page.goto(`/reset-password?token=${reset}`);
  const password = "owner's fresh e2e password";
  await L(page, "New password").fill(password);
  await L(page, "Repeat password").fill(password);
  await page.getByRole("button", { name: "Update password" }).click();
  await page.waitForURL(/\/feed/);
  await page.context().clearCookies();
  await signIn(page, { ...a, email: oldEmail, password });
});
