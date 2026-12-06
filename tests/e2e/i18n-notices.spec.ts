import { expect, test } from "@playwright/test";

/**
 * I18N-05 (#233): the remaining auth pages, the contact page, the legal-text notice and the root
 * metadata in Brazilian Portuguese. Playwright asks for en-US, so the locale cookie switches it here.
 */
test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: "locale", value: "pt-BR", url: baseURL ?? "http://localhost:3000" }]);
});

test("the token pages and the contact page render in Portuguese", async ({ page }) => {
  await page.goto("/verify-email");
  await expect(page.getByRole("heading", { level: 1, name: "Confirme seu e-mail" })).toBeVisible();
  await expect(page.getByText(/Este link está incompleto/)).toBeVisible();
  await expect(page).toHaveTitle(/^Confirme seu e-mail/);

  await page.goto("/unsubscribe?token=nope");
  await expect(page.getByRole("heading", { level: 1, name: "Cancelar inscrição" })).toBeVisible();
  await expect(page.getByText(/Este link de cancelamento é inválido ou expirou/)).toBeVisible();

  await page.goto("/contact");
  await expect(page.getByRole("heading", { level: 1, name: "Fale conosco" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Denúncias de abuso e pedidos de remoção de conteúdo" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enviar mensagem" })).toBeVisible();
  await expect(page.locator('meta[property="og:locale"]')).toHaveAttribute("content", "pt_BR");
});

test("the legal texts stay in English, with a note saying so", async ({ page }) => {
  await page.goto("/privacy");
  await expect(page.getByRole("note").filter({ hasText: "O texto em inglês abaixo é a versão oficial" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeVisible();
  await expect(page.locator("article").first()).toHaveAttribute("lang", "en");
});
