import { expect, test } from "@playwright/test";
import { account, hydrated, signUpAndVerify, uid } from "./helpers";

/**
 * I18N-02 (#230): the feed, a post, its toasts, saved posts, notifications and discover in Brazilian
 * Portuguese. Playwright's browser asks for en-US (every other spec runs in English), so this member
 * picks Portuguese through the `locale` cookie the language switcher sets.
 */
test("a member posts and saves in Portuguese, and the feed, saved, notifications and discover pages follow", async ({ page }) => {
  const a = account("i18n-feed", "Bia Abelha");
  await signUpAndVerify(page, a);
  await page.context().addCookies([{ name: "locale", value: "pt-BR", url: new URL(page.url()).origin }]);

  await page.goto("/feed");
  await expect(page.getByRole("heading", { name: "Feed da colmeia", level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/^Início/);
  await expect(page.getByRole("navigation", { name: "Modo do feed" }).getByRole("link", { name: "Para você" })).toBeVisible();

  const composer = page.getByRole("region", { name: "Criar uma publicação" });
  await expect(composer.getByText("Imagem", { exact: true })).toBeVisible();
  const text = `Procuro alguém para desenhar a colmeia (${uid()}).`;
  const body = page.getByLabel("Texto da publicação");
  await hydrated(body);
  await body.fill(text);
  await expect(body).toHaveValue(text);
  await composer.getByRole("button", { name: /Publicar/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "Publicado." }).first()).toBeVisible();

  const post = page.getByRole("article", { name: `Publicação de ${a.name}` }).filter({ hasText: text }).first();
  await expect(post).toBeVisible();
  await expect(post.locator("time").first()).toHaveText(/agora mesmo|há \d+ minutos?/);
  const save = post.getByRole("button", { name: "Salvar" });
  await hydrated(save);
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "Salva para depois." }).first()).toBeVisible();

  await page.goto("/saved");
  await expect(page.getByRole("heading", { name: "Publicações salvas", level: 1 })).toBeVisible();
  await expect(page.getByRole("article", { name: `Publicação de ${a.name}` }).filter({ hasText: text })).toBeVisible();

  await page.goto("/notifications");
  await expect(page.getByRole("heading", { name: "Notificações", level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Filtro" }).getByRole("link", { name: "Não lidas" })).toBeVisible();

  await page.goto("/discover");
  await expect(page.getByRole("heading", { name: "Descobrir", level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Tipo de resultado" }).getByRole("link", { name: "Visão geral" })).toBeVisible();
  await expect(page.getByLabel("Pesquisar", { exact: true })).toHaveAttribute("placeholder", /^Experimente/);
});
