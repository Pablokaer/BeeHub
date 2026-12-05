import { expect, test } from "@playwright/test";
import { account, L, newUserPage, query, signUpAndVerify, uid } from "./helpers";

/**
 * LAUNCH-14: robots.txt, sitemap.xml and the manifest are served, and members who opt out of
 * search are marked noindex and left out of the sitemap.
 */
const NOINDEX = /<meta name="robots" content="noindex/;

test("robots.txt, sitemap.xml and the web manifest answer 200", async ({ request }) => {
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  const txt = await robots.text();
  expect(txt).toMatch(/User-Agent: \*/i);
  expect(txt).toContain("Disallow: /settings");
  expect(txt).toContain("Disallow: /api/");
  expect(txt).toMatch(/Sitemap: http:\/\/localhost:\d+\/sitemap\.xml/);

  const sitemap = await request.get("/sitemap.xml");
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()["content-type"]).toContain("xml");
  expect(await sitemap.text()).toContain("<urlset");

  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.status()).toBe(200);
  expect((await manifest.json()).name).toBe("BeeHub");
});

test("a profile that opted out of search is noindex and not in the sitemap; a public one is listed", async ({ request, browser }) => {
  const shown = account("seo-shown", "Sara Shown");
  const hidden = account("seo-hidden", "Hugo Hidden");
  const shownPage = await newUserPage(browser);
  await signUpAndVerify(shownPage, shown);
  const hiddenPage = await newUserPage(browser);
  await signUpAndVerify(hiddenPage, hidden);

  // Opt out through the privacy settings, as a member would.
  await hiddenPage.goto("/settings/privacy");
  await L(hiddenPage, "Show me in search and recommendations").uncheck();
  await hiddenPage.getByRole("button", { name: "Save privacy settings" }).click();
  await expect
    .poll(async () => (await query<{ searchable: boolean }>(`SELECT p.searchable FROM "Profile" p JOIN "User" u ON u.id = p."userId" WHERE u.username = $1`, [hidden.username]))[0]?.searchable)
    .toBe(false);

  // Signed-out, as a crawler: the opted-out profile still opens, but asks not to be indexed.
  const hiddenHtml = await (await request.get(`/u/${hidden.username}`)).text();
  expect(hiddenHtml).toMatch(NOINDEX);
  const shownHtml = await (await request.get(`/u/${shown.username}`)).text();
  expect(shownHtml).not.toMatch(NOINDEX);
  expect(shownHtml).toContain(`<link rel="canonical" href="http://localhost:3100/u/${shown.username}"`);

  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).toContain(`/u/${shown.username}</loc>`);
  expect(sitemap).not.toContain(`/u/${hidden.username}</loc>`);
});

test("a public project has a share image and is in the sitemap; a private one is neither", async ({ request, browser }) => {
  const owner = account("seo-proj", "Paula Project");
  const ownerPage = await newUserPage(browser);
  await signUpAndVerify(ownerPage, owner);
  const slugs = { open: `seo-open-${uid()}`, closed: `seo-closed-${uid()}` };
  for (const [kind, slug] of Object.entries(slugs)) {
    await ownerPage.goto("/projects/new");
    await L(ownerPage, "Project name").fill(`SEO ${kind} lab`);
    await L(ownerPage, "Project URL").fill(slug);
    await L(ownerPage, "One-line summary").fill("A project used to check search metadata.");
    await L(ownerPage, "Visibility").selectOption(kind === "open" ? "PUBLIC" : "PRIVATE");
    await ownerPage.getByRole("button", { name: "Create project" }).click();
    await ownerPage.waitForURL(`**/p/${slug}`);
  }

  // The team member's own view of the private project is still marked noindex.
  await expect.poll(() => ownerPage.content()).toMatch(NOINDEX);

  const html = await (await request.get(`/p/${slugs.open}`)).text();
  expect(html).not.toMatch(NOINDEX);
  expect(html).toContain('<meta property="og:title" content="SEO open lab"');
  const og = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
  expect(og, "og:image").toBeTruthy();
  const image = await request.get(og!.replace(/&amp;/g, "&"));
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toBe("image/png");

  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).toContain(`/p/${slugs.open}</loc>`);
  expect(sitemap).not.toContain(`/p/${slugs.closed}</loc>`);
});
