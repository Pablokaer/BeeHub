import { expect, test, type Page } from "@playwright/test";
import { account, hydrated, L, query, signIn, signUpAndVerify } from "./helpers";

/**
 * Interface language (I18N-01, #71). Playwright's browser asks for en-US, so every other spec runs in
 * English; these switch to Brazilian Portuguese with the language switcher.
 */

const switcher = (page: Page) => page.getByTestId("language-switcher").filter({ visible: true }).first();

async function switchTo(page: Page, language: "Português (Brasil)" | "English") {
  const button = switcher(page).getByRole("button", { name: language, exact: true });
  await hydrated(button);
  await button.click();
}

const cookie = async (page: Page) => (await page.context().cookies()).find((c) => c.name === "locale")?.value;

test("a visitor switches the sign-in page to Portuguese, and the choice sticks", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  await switchTo(page, "Português (Brasil)");
  await expect(page.getByRole("heading", { name: "Que bom ver você de novo" })).toBeVisible();
  await expect(L(page, "E-mail", { exact: true })).toBeVisible();
  await expect(L(page, "Senha", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Esqueceu sua senha?" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
  await expect(page).toHaveTitle(/^Entrar/);
  expect(await cookie(page)).toBe("pt-BR");

  // A fresh load: the cookie decides, and <html lang> is right from the first paint.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Que bom ver você de novo" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "pt-BR");
  await page.goto("/signup");
  await expect(page.getByRole("heading", { name: "Participe do BeeHub" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^Tenho pelo menos \d+ anos$/ })).toBeVisible();

  await switchTo(page, "English");
  await expect(page.getByRole("heading", { name: "Join BeeHub" })).toBeVisible();
  expect(await cookie(page)).toBe("en");
});

test("a member's language is saved to the account, dates follow it, and it applies on another device", async ({ page, browser }) => {
  const a = account("i18n", "Lia Língua");
  await signUpAndVerify(page, a);

  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await switchTo(page, "Português (Brasil)");
  await expect(page.getByRole("heading", { name: "Configurações", level: 1 })).toBeVisible();
  // The session list: a date and a relative time in Portuguese ("entrou em 5 de dez. de 2026 · ativa agora mesmo").
  await expect(page.getByTestId("session-details").first()).toHaveText(/entrou em \d{1,2} de [a-zç]{3}\. de \d{4} · ativa (agora mesmo|há \d+ minutos?)/);
  const [saved] = await query<{ locale: string | null }>(`SELECT locale FROM "User" WHERE email = $1`, [a.email]);
  expect(saved?.locale).toBe("pt-BR");

  // Another browser that asks for English: signing in brings the saved language back.
  const ctx = await browser.newContext();
  const other = await ctx.newPage();
  await signIn(other, a);
  await other.goto("/settings");
  await expect(other.getByRole("heading", { name: "Configurações", level: 1 })).toBeVisible();
  await expect(other.locator("html")).toHaveAttribute("lang", "pt-BR");
  expect((await ctx.cookies()).find((c) => c.name === "locale")?.value).toBe("pt-BR");
  await ctx.close();
});
