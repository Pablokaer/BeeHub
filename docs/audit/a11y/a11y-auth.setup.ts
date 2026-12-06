import fs from "node:fs";
import { expect, test as setup } from "@playwright/test";
import { AUTH_DIR, PASSWORD, PRIVATE_SLUG, authFile, query, writeJson, type Fixtures } from "./a11y-lib";

/** Resolves real ids/slugs from the seeded DB and signs in the audit accounts (mouse allowed here). */
setup("resolve fixtures and sign in", async ({ browser }) => {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const one = async (sql: string, params: unknown[] = []) => {
    const rows = await query<{ v: string }>(sql, params);
    const v = rows[0]?.v;
    expect(v, sql).toBeTruthy();
    if (!v) throw new Error(`no row for ${sql}`);
    return v;
  };
  const ana = await one(`SELECT id AS v FROM "User" WHERE username='ana'`);
  // Projects ana runs as owner. Since organizations own their projects (#51), the creator of an
  // org project is only a project ADMIN and the org's OWNERs act as its owners, so the seeded
  // StudyPilot (Nova Labs) has no ProjectMember OWNER row. Accept both kinds of ownership.
  const anaOwns = `p.status='ACTIVE' AND p.slug <> $2 AND (
    EXISTS (SELECT 1 FROM "ProjectMember" pm WHERE pm."projectId"=p.id AND pm."userId"=$1 AND pm.role='OWNER')
    OR EXISTS (SELECT 1 FROM "OrganizationMember" om WHERE om."organizationId"=p."organizationId" AND om."userId"=$1 AND om.role='OWNER'))`;
  const fixtures: Fixtures = {
    anaProject: await one(`SELECT p.slug AS v FROM "Project" p WHERE ${anaOwns} ORDER BY p."createdAt", p.slug LIMIT 1`, [ana, PRIVATE_SLUG]),
    anaOrg: await one(`SELECT o.slug AS v FROM "Organization" o JOIN "OrganizationMember" m ON m."organizationId"=o.id WHERE m."userId"=$1 AND m.role='OWNER' ORDER BY o."createdAt", o.slug LIMIT 1`, [ana]),
    anaOpportunity: await one(`SELECT o.id AS v FROM "Opportunity" o JOIN "Project" p ON p.id=o."projectId" WHERE ${anaOwns} ORDER BY o."createdAt", o.id LIMIT 1`, [ana, PRIVATE_SLUG]),
    applyOpportunity: await one(`SELECT o.id AS v FROM "Opportunity" o JOIN "Project" p ON p.id=o."projectId" WHERE p.slug='pixel-garden' AND o.status='OPEN' LIMIT 1`),
    anaPost: await one(`SELECT id AS v FROM "Post" WHERE "authorId"='${ana}' AND coalesce(body,'') <> '' AND body NOT LIKE '%[a11y-audit]%' ORDER BY "createdAt" DESC LIMIT 1`),
    otherPost: await one(`SELECT p.id AS v FROM "Post" p JOIN "User" u ON u.id=p."authorId" WHERE u.username='diogo' ORDER BY p."createdAt" DESC LIMIT 1`),
    conversation: await one(`SELECT cp."conversationId" AS v FROM "ConversationParticipant" cp WHERE cp."userId"='${ana}' LIMIT 1`),
    tag: await one(`SELECT t.slug AS v FROM "PostTag" pt JOIN "Tag" t ON t.id=pt."tagId" GROUP BY t.slug ORDER BY count(*) DESC LIMIT 1`),
    connectTarget: "elena",
    otherProfile: "diogo",
    privateSlug: PRIVATE_SLUG,
  };

  for (const who of ["ana", "morgan"] as const) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill(`${who}@demo.collabhub.local`);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/feed/);
    await ctx.storageState({ path: authFile(who) });

    // A private project is needed to check what signed-out visitors get (status code + no leak).
    if (who === "ana") {
      const exists = await query(`SELECT 1 FROM "Project" WHERE slug=$1`, [PRIVATE_SLUG]);
      if (!exists.length) {
        await page.goto("/projects/new");
        await page.getByLabel("Project name").fill("A11y audit private probe");
        await page.getByLabel("Project URL").fill(PRIVATE_SLUG);
        await page.getByLabel("One-line summary").fill("[a11y-audit] private project used to probe signed-out status codes.");
        await page.getByLabel("Visibility").selectOption("PRIVATE");
        await page.getByRole("button", { name: "Create project" }).click();
        await page.waitForURL(`**/p/${PRIVATE_SLUG}`);
      }
    }
    await ctx.close();
  }
  writeJson("fixtures.json", fixtures);
});
