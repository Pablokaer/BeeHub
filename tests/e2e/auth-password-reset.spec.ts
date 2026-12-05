import { expect, test } from "@playwright/test";
import { account, expectToast, issueEmailedToken, L, signIn, signOut, signUpAndVerify, submitLogin, T } from "./helpers";

test("a forgotten password is reset from the emailed link, which works once and replaces the old password", async ({ page }) => {
  const a = account("reset", "Rita Reset");
  await signUpAndVerify(page, a);
  await signOut(page);

  // Asking for a link answers the same whether or not the address is registered.
  await page.goto("/login");
  await page.getByRole("link", { name: /Forgot/ }).click();
  await expect(page).toHaveURL(/\/forgot-password/);
  await L(page, "Email").fill(a.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(T(page, "If an account exists for that email, a reset link is on its way.")).toBeVisible();

  const token = await issueEmailedToken(a.email, "password-reset", a.email, "PASSWORD_RESET");
  await page.goto(`/reset-password?token=${token}`);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  const newPassword = "a brand new e2e password";
  await L(page, "New password").fill(newPassword);
  await L(page, "Repeat password").fill(newPassword);
  await page.getByRole("button", { name: "Update password" }).click();
  // Resetting signs this browser in.
  await page.waitForURL(/\/feed/);
  await expectToast(page, "Your password was updated");

  // The link works once.
  await signOut(page);
  await page.goto(`/reset-password?token=${token}`);
  await L(page, "New password").fill("yet another e2e password");
  await L(page, "Repeat password").fill("yet another e2e password");
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(T(page, "This reset link is invalid or has expired")).toBeVisible();

  // The old password no longer signs in; the new one does.
  await submitLogin(page, a.email, a.password);
  await expect(page).toHaveURL(/\/login/);
  await expect(T(page, "Incorrect email or password.")).toBeVisible();
  await signIn(page, { ...a, password: newPassword });
});
