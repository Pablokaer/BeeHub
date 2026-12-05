import { expect, test } from "@playwright/test";
import { account, newUserPage, signUpAndVerify, uid, L } from "./helpers";

/**
 * REL-05: entity pages stream behind a prerendered shell, so a page's own notFound() can't
 * change the status. Proxy (src/proxy.ts) checks the entity first and answers a real 404.
 */
const missing = [
  "/u/nobody-here-zz",
  "/u/nobody-here-zz/connections",
  "/p/no-such-project-zz",
  "/o/no-such-org-zz",
  "/posts/no-such-post-zz",
  "/opportunities/no-such-opportunity-zz",
  "/tags/no-such-tag-zz",
];

for (const path of missing) {
  test(`missing entity answers 404: ${path}`, async ({ page }) => {
    const res = await page.goto(path);
    expect(res?.status()).toBe(404);
    // A rewrite, not a redirect: the address bar keeps the requested path.
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(page.getByRole("heading", { name: "This page isn't available" })).toBeVisible();
  });
}

test("existing entities answer 200 and private ones 404 to outsiders", async ({ page, request, browser }) => {
  const owner = account("rel05", "Rita Status");
  const ownerPage = await newUserPage(browser);
  await signUpAndVerify(ownerPage, owner);
  const slug = `hidden-${uid()}`;
  await ownerPage.goto("/projects/new");
  await L(ownerPage, "Project name").fill("Hidden Status Lab");
  await L(ownerPage, "Project URL").fill(slug);
  await L(ownerPage, "One-line summary").fill("A private project that must look missing to outsiders.");
  await L(ownerPage, "Visibility").selectOption("PRIVATE");
  await ownerPage.getByRole("button", { name: "Create project" }).click();
  await ownerPage.waitForURL(`**/p/${slug}`);

  // The team sees it; signed-out visitors get the same 404 as for a missing project.
  expect((await ownerPage.goto(`/p/${slug}`))?.status()).toBe(200);
  const res = await page.goto(`/p/${slug}`);
  expect(res?.status()).toBe(404);
  expect(new URL(page.url()).pathname).toBe(`/p/${slug}`);
  expect(await page.content()).not.toContain("must look missing");

  // Real public pages keep answering 200.
  expect((await request.get(`/u/${owner.username}`)).status()).toBe(200);
  expect((await request.get("/opportunities")).status()).toBe(200);
});
