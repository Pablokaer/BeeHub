import { expect, test } from "@playwright/test";
import { account, expectToast, issueEmailedToken, L, query, signIn, signUpAndVerify, T } from "./helpers";

test("deleting an account signs out and schedules the erasure; the emailed link keeps the account", async ({ page }) => {
  const a = account("del", "Dana Delete");
  await signUpAndVerify(page, a);

  await page.goto("/settings/data");
  await L(page, "Type DELETE").fill("delete");
  await L(page, "Your password", { exact: true }).fill(a.password);
  await page.getByRole("button", { name: "Delete my account" }).click();
  await expect(T(page, "Type DELETE to confirm")).toBeVisible();
  await L(page, "Type DELETE").fill("DELETE");
  await L(page, "Your password", { exact: true }).fill(a.password);
  await page.getByRole("button", { name: "Delete my account" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expectToast(page, "will be erased on");
  const [scheduled] = await query<{ status: string; deletionScheduledFor: Date | null }>(
    `SELECT status, "deletionScheduledFor" FROM "User" WHERE email = $1`,
    [a.email],
  );
  expect(scheduled?.status).toBe("DEACTIVATED");
  expect(scheduled?.deletionScheduledFor).toBeTruthy();
  // The session ended with the request.
  await page.goto("/feed");
  await expect(page).toHaveURL(/\/login/);

  // The restore link needs one click (link scanners that prefetch it can't use it up).
  const token = await issueEmailedToken(a.email, "account-deletion", a.email, "ACCOUNT_RESTORE");
  await page.goto(`/restore-account?token=${token}`);
  await expect(page.getByRole("heading", { name: "Keep your account" })).toBeVisible();
  const [untouched] = await query<{ deletionScheduledFor: Date | null }>(`SELECT "deletionScheduledFor" FROM "User" WHERE email = $1`, [a.email]);
  expect(untouched?.deletionScheduledFor).toBeTruthy();
  await page.getByRole("button", { name: "Keep my account" }).click();
  await page.waitForURL(/\/login/);
  await expectToast(page, "Your account is restored");
  const [restored] = await query<{ status: string; deletionScheduledFor: Date | null }>(
    `SELECT status, "deletionScheduledFor" FROM "User" WHERE email = $1`,
    [a.email],
  );
  expect(restored).toEqual({ status: "ACTIVE", deletionScheduledFor: null });

  // The link works once, and the account signs in as before.
  await page.goto(`/restore-account?token=${token}`);
  await page.getByRole("button", { name: "Keep my account" }).click();
  await expect(T(page, "This link is invalid or has expired.")).toBeVisible();
  await signIn(page, a);
});
