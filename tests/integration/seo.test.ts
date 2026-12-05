import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createProject } from "@/server/projects";
import { createOrganization } from "@/server/organizations";
import { createOpportunity } from "@/server/opportunities";
import { getProfileSeo, getPublicOpportunityCard, getPublicProjectCard, listSitemapEntries } from "@/server/seo";
import sitemap from "@/app/sitemap";
import { createUser, resetDb } from "../helpers";

// Route handlers call connection(), which needs a request scope; tests call them directly.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => undefined }));
// SITE_INDEXABLE, switchable per test; everything else is the real environment.
const site = vi.hoisted(() => ({ indexable: true }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/env")>();
  return { ...actual, env: () => ({ ...actual.env(), SITE_INDEXABLE: site.indexable }) };
});

const projectInput = (slug: string, extra: Record<string, unknown> = {}) => ({
  name: `Project ${slug}`,
  slug,
  summary: "An AI assistant that helps students study better.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: ["Python"],
  topics: ["Education"],
  ...extra,
});

const oppInput = (owner: string, extra: Record<string, unknown> = {}) => ({
  owner,
  position: "frontend-developer",
  title: "Frontend developer for our study assistant",
  description: "Help us build the web interface in React and TypeScript. Beginners welcome.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: ["React"],
  topics: ["Education"],
  publish: true,
  ...extra,
});

async function setProfile(userId: string, data: { visibility?: "PUBLIC" | "MEMBERS"; searchable?: boolean }) {
  await db.profile.update({ where: { userId }, data });
}

describe("sitemap and search metadata list public entities only", () => {
  beforeEach(async () => {
    site.indexable = true;
    await resetDb();
  });

  it("leaves out members-only, opted-out, suspended, deactivated, pending-deletion and deleted members", async () => {
    await createUser({ username: "shown" });
    const membersOnly = await createUser({ username: "membersonly" });
    await setProfile(membersOnly.id, { visibility: "MEMBERS" });
    const optedOut = await createUser({ username: "optedout" });
    await setProfile(optedOut.id, { searchable: false });
    const suspended = await createUser({ username: "suspended" });
    await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });
    const leaving = await createUser({ username: "leaving" });
    await db.user.update({ where: { id: leaving.id }, data: { status: "DEACTIVATED", deletionScheduledFor: new Date(Date.now() + 86_400_000) } });
    const deleted = await createUser({ username: "deleted" });
    await db.user.update({ where: { id: deleted.id }, data: { status: "DELETED" } });

    const paths = (await listSitemapEntries()).map((e) => e.path);
    expect(paths).toContain("/u/shown");
    for (const u of ["membersonly", "optedout", "suspended", "leaving", "deleted"]) expect(paths, u).not.toContain(`/u/${u}`);
    expect(paths).toEqual(expect.arrayContaining(["/", "/discover", "/opportunities", "/privacy", "/terms"]));
  });

  it("lists public projects, active organizations and open opportunities, nothing private, archived, removed or draft", async () => {
    const owner = await createUser({ username: "owner" });
    const pub = await createProject(owner, projectInput("open-lab"));
    await createProject(owner, projectInput("closed-lab", { visibility: "PRIVATE" }));
    const archived = await createProject(owner, projectInput("old-lab"));
    await db.project.update({ where: { id: archived.id }, data: { status: "ARCHIVED" } });
    await createOrganization(owner, { name: "Acme Labs", slug: "acme-labs", type: "STARTUP", tags: [] });
    const gone = await createOrganization(owner, { name: "Gone Inc", slug: "gone-inc", type: "STARTUP", tags: [] });
    await db.organization.update({ where: { id: gone.id }, data: { status: "REMOVED" } });
    const open = await createOpportunity(owner, oppInput(`project:${pub.id}`));
    const draft = await createOpportunity(owner, oppInput(`project:${pub.id}`, { publish: false }));
    const hidden = await createProject(owner, projectInput("hidden-lab"));
    const privOpp = await createOpportunity(owner, oppInput(`project:${hidden.id}`));
    await db.project.update({ where: { id: hidden.id }, data: { visibility: "PRIVATE" } });
    const closed = await createOpportunity(owner, oppInput(`project:${pub.id}`));
    await db.opportunity.update({ where: { id: closed.id }, data: { status: "CLOSED" } });

    const paths = (await listSitemapEntries()).map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(["/p/open-lab", "/o/acme-labs", `/opportunities/${open.id}`]));
    for (const p of ["/p/closed-lab", "/p/old-lab", "/p/hidden-lab", "/o/gone-inc", `/opportunities/${draft.id}`, `/opportunities/${privOpp.id}`, `/opportunities/${closed.id}`]) {
      expect(paths, p).not.toContain(p);
    }

    // Share images show public entities only.
    expect(await getPublicProjectCard("open-lab")).toMatchObject({ name: "Project open-lab", stage: "PROTOTYPE" });
    expect(await getPublicProjectCard("closed-lab")).toBeNull();
    expect(await getPublicProjectCard("old-lab")).toBeNull();
    expect(await getPublicOpportunityCard(open.id)).toMatchObject({ title: expect.any(String), project: { name: "Project open-lab" } });
    expect(await getPublicOpportunityCard(draft.id)).toBeNull();
    expect(await getPublicOpportunityCard(privOpp.id)).toBeNull();
  });

  it("serves absolute URLs, and nothing at all when the site is not indexable", async () => {
    await createUser({ username: "shown" });
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.every((u) => /^https?:\/\//.test(u))).toBe(true);
    expect(urls.some((u) => u.endsWith("/u/shown"))).toBe(true);

    site.indexable = false;
    expect(await listSitemapEntries()).toEqual([]);
  });
});

describe("getProfileSeo (profile robots tag)", () => {
  beforeEach(resetDb);

  it("indexes public, searchable, active members only, and hides members-only names", async () => {
    const shown = await createUser({ username: "shown", name: "Sara Shown" });
    await db.profile.update({ where: { userId: shown.id }, data: { headline: "Data engineer" } });
    expect(await getProfileSeo("shown")).toMatchObject({ visible: true, indexable: true, displayName: "Sara Shown", headline: "Data engineer" });

    const optedOut = await createUser({ username: "optedout" });
    await setProfile(optedOut.id, { searchable: false });
    expect(await getProfileSeo("optedout")).toMatchObject({ visible: true, indexable: false });

    const membersOnly = await createUser({ username: "membersonly", name: "Mona Members" });
    await setProfile(membersOnly.id, { visibility: "MEMBERS" });
    const seo = await getProfileSeo("membersonly");
    expect(seo).toEqual({ visible: false, indexable: false });
    expect(JSON.stringify(seo)).not.toContain("Mona");

    const suspended = await createUser({ username: "suspended" });
    await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });
    expect(await getProfileSeo("suspended")).toEqual({ visible: false, indexable: false });
    expect(await getProfileSeo("nobody")).toEqual({ visible: false, indexable: false });
  });
});
