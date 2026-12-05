import { expect, test } from "@playwright/test";
import { account, L, query, signOut, signUpAndVerify, submitLogin, T, totpCode } from "./helpers";

test("two-factor: enrol an authenticator, sign in with a code, then with a one-time recovery code", async ({ page }) => {
  const a = account("tfa", "Tess Twofactor");
  await signUpAndVerify(page, a);

  // Enrol: the setup key is what the authenticator app is given.
  await page.goto("/settings/security");
  await page.getByRole("button", { name: "Set up authenticator app" }).click();
  const key = page.locator('code[aria-label^="Setup key"]');
  await expect(key).toBeVisible();
  const secret = (await key.innerText()).replace(/\s/g, "");
  expect(secret).toMatch(/^[A-Z2-7]+$/i);
  await L(page, "Current password").fill(a.password);
  await L(page, "6-digit code").fill(totpCode(secret));
  await page.getByRole("button", { name: "Turn on" }).click();

  // The recovery codes are shown once, in place of the form.
  await expect(page.getByRole("heading", { name: "Save your recovery codes" })).toBeVisible();
  const codes = await page.getByRole("list", { name: "Recovery codes" }).getByRole("listitem").allInnerTexts();
  expect(codes).toHaveLength(10);
  await page.getByRole("button", { name: "I've saved them" }).click();
  await expect(T(page, "Signing in asks for a code from your authenticator app")).toBeVisible();

  // Sign in: the password alone only opens the second step.
  await signOut(page);
  await submitLogin(page, a.email, a.password);
  await page.waitForURL(/\/login\/two-factor/);
  await page.goto("/feed");
  await expect(page).toHaveURL(/\/login/);
  await submitLogin(page, a.email, a.password);
  await page.waitForURL(/\/login\/two-factor/);
  await L(page, "Authentication code").fill("000000" === totpCode(secret) ? "111111" : "000000");
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await expect(T(page, "That code didn't work")).toBeVisible();
  await expect(page).toHaveURL(/\/login\/two-factor/);
  // Each time step is accepted once and enrolment used the current one: the next step's code is still in
  // the server's window, as an authenticator a few seconds ahead would show it.
  await L(page, "Authentication code").fill(totpCode(secret, Date.now() + 30_000));
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await page.waitForURL(/\/feed/);

  // Lost device: a recovery code signs in once.
  await signOut(page);
  await submitLogin(page, a.email, a.password);
  await page.waitForURL(/\/login\/two-factor/);
  await page.getByRole("link", { name: "Lost your device? Use a recovery code" }).click();
  await L(page, "Recovery code").fill(codes[0]!);
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await page.waitForURL(/\/feed/);
  const [left] = await query<{ n: string }>(
    `SELECT count(*) AS n FROM "RecoveryCode" r JOIN "User" u ON u.id = r."userId" WHERE u.email = $1 AND r."usedAt" IS NULL`,
    [a.email],
  );
  expect(Number(left?.n)).toBe(9);

  // The same recovery code does not work twice.
  await signOut(page);
  await submitLogin(page, a.email, a.password);
  await page.waitForURL(/\/login\/two-factor/);
  await page.getByRole("link", { name: "Lost your device? Use a recovery code" }).click();
  await L(page, "Recovery code").fill(codes[0]!);
  await page.getByRole("button", { name: "Verify and sign in" }).click();
  await expect(T(page, "That code didn't work")).toBeVisible();
  await expect(page).toHaveURL(/\/login\/two-factor/);
});
