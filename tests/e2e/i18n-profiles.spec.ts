import { expect, test, type Page } from "@playwright/test";
import { account, expectToast, newUserPage, signUpAndVerify } from "./helpers";

/**
 * Profiles, network, messages and analytics in Brazilian Portuguese (I18N-03, #231). Playwright asks
 * for en-US, so this spec sets the `locale` cookie (what the language switcher stores) on its own page.
 */

async function usePortuguese(page: Page) {
  await page.context().addCookies([{ name: "locale", value: "pt-BR", url: new URL(page.url()).origin }]);
}

test("a member edits their profile, connects and browses network, messages and analytics in Portuguese", async ({ page, browser }) => {
  const other = account("i18n-peer", "Bruno Ponte");
  const otherPage = await newUserPage(browser);
  await signUpAndVerify(otherPage, other);
  await otherPage.context().close();

  const me = account("i18n-prof", "Lia Perfil");
  await signUpAndVerify(page, me);
  await usePortuguese(page);

  // Profile edit: labels, a server-side validation message and the success toast.
  await page.goto("/profile/edit");
  await expect(page.getByRole("heading", { name: "Editar perfil", level: 1 })).toBeVisible();
  const name = page.getByRole("textbox", { name: /^Nome/ }).first();
  await name.fill("L");
  await page.getByRole("button", { name: "Salvar perfil" }).click();
  await expect(page.getByText("Nome: use pelo menos 2 caracteres").first()).toBeVisible();
  await name.fill(me.name);
  await page.getByRole("textbox", { name: /^Título profissional/ }).fill("Designer de produto");
  await page.getByRole("button", { name: "Salvar perfil" }).click();
  await expectToast(page, "Perfil salvo.");

  // Own profile: tabs and the About tab's dates in Portuguese.
  await page.goto(`/u/${me.username}?tab=about`);
  const tabs = page.getByRole("navigation", { name: "Seções do perfil" });
  await expect(tabs.getByRole("link", { name: "Sobre" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Sobre Lia" })).toBeVisible();
  await expect(page.getByText("Membro desde")).toBeVisible();
  await expect(page.getByText(/\d{1,2} de [a-zç]{3}\. de \d{4}/).first()).toBeVisible();

  // Someone else's profile: the connect button, its toast and the new state.
  await page.goto(`/u/${other.username}`);
  await page.getByRole("button", { name: `Conectar com ${other.name}` }).click();
  await expectToast(page, "Pedido de conexão enviado.");
  await expect(page.getByRole("button", { name: "Pedido enviado" })).toBeVisible();

  // Network: tabs and the sent request.
  await page.goto("/network/requests");
  await expect(page.getByRole("heading", { name: "Minha rede", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Pedidos/ })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Pedidos enviados")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retirar" })).toBeVisible();

  await page.goto("/messages");
  await expect(page.getByRole("heading", { name: "Mensagens", level: 1 })).toBeVisible();
  await expect(page.getByText("Ainda não há conversas")).toBeVisible();

  await page.goto("/analytics");
  await expect(page.getByRole("heading", { name: "Suas estatísticas", level: 1 })).toBeVisible();
  await expect(page.getByText(/^Últimos 30 dias · /)).toBeVisible();
  await expect(page).toHaveTitle(/^Suas estatísticas/);
});
