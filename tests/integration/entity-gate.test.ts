import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createSession, viewerFromSessionToken } from "@/server/auth/service";
import type { Viewer } from "@/server/auth/types";
import { gatedEntityFor, isEntityVisible, type GatedEntity } from "@/server/entity-gate";
import { createProject, getProjectPage } from "@/server/projects";
import { createOrganization, getOrganizationPage } from "@/server/organizations";
import { createOpportunity, getOpportunity } from "@/server/opportunities";
import { createPost, getPost } from "@/server/posts";
import { getPublicProfile } from "@/server/profiles";
import { getTagBySlug } from "@/server/tags";
import { blockUser } from "@/server/social/graph";
import { createUser, resetDb, type TestUser } from "../helpers";

describe("gatedEntityFor", () => {
  it("maps entity pages and leaves everything else alone", () => {
    expect(gatedEntityFor("/u/ana")).toEqual({ kind: "user", username: "ana", connections: false });
    expect(gatedEntityFor("/u/ana/connections")).toEqual({ kind: "user", username: "ana", connections: true });
    expect(gatedEntityFor("/p/study-ai")).toEqual({ kind: "project", slug: "study-ai" });
    expect(gatedEntityFor("/o/acme")).toEqual({ kind: "organization", slug: "acme" });
    expect(gatedEntityFor("/posts/abc")).toEqual({ kind: "post", id: "abc" });
    expect(gatedEntityFor("/opportunities/abc")).toEqual({ kind: "opportunity", id: "abc" });
    expect(gatedEntityFor("/tags/c%23")).toEqual({ kind: "tag", slug: "c#" });
    for (const path of ["/", "/feed", "/opportunities", "/opportunities/new", "/opportunities/manage", "/opportunities/abc/edit", "/p/x/connections", "/projects/x/manage", "/u/%E0%A4%A"]) {
      expect(gatedEntityFor(path), path).toBeNull();
    }
  });
});

describe("isEntityVisible (Proxy 404 gate) agrees with the pages", () => {
  beforeEach(resetDb);

  // Signed in with a second factor where the account has one, so the moderator has staff access (SEC-09).
  const tokenOf = async (u: TestUser | null) => (u ? (await createSession(u.id, {}, { twoFactorVerified: true })).token : null);

  it("covers missing, private, archived, removed and blocked entities", async () => {
    const owner = await createUser({ username: "owner" });
    const outsider = await createUser({ username: "outsider" });
    const mod = await createUser({ username: "moddy", role: "MODERATOR" });
    await db.twoFactor.create({ data: { userId: mod.id, secret: "unused-in-this-test", enabledAt: new Date() } });
    const blocker = await createUser({ username: "blocker" });
    await blockUser(blocker, outsider.id);

    const pub = await createProject(owner, projectInput("open-lab"));
    await createProject(owner, projectInput("closed-lab", { visibility: "PRIVATE" }));
    const archived = await createProject(owner, projectInput("old-lab"));
    await db.project.update({ where: { id: archived.id }, data: { status: "ARCHIVED" } });
    await createOrganization(owner, { name: "Acme Labs", slug: "acme-labs", type: "STARTUP", tags: [] });
    const gone = await createOrganization(owner, { name: "Gone Inc", slug: "gone-inc", type: "STARTUP", tags: [] });
    await db.organization.update({ where: { id: gone.id }, data: { status: "REMOVED" } });
    const openOpp = await createOpportunity(owner, oppInput(`project:${pub.id}`));
    // An opportunity whose project went private after publishing.
    const hidden = await createProject(owner, projectInput("hidden-lab"));
    const privOpp = await createOpportunity(owner, oppInput(`project:${hidden.id}`));
    await db.project.update({ where: { id: hidden.id }, data: { visibility: "PRIVATE" } });
    // A non-manager member of the private project sees its published opportunities, not its drafts (OPP-05).
    const teammate = await createUser({ username: "teammate" });
    await db.projectMember.create({ data: { projectId: hidden.id, userId: teammate.id, role: "MEMBER" } });
    const hiddenDraft = await createOpportunity(owner, oppInput(`project:${hidden.id}`, { publish: false }));
    const draft = await createOpportunity(owner, oppInput(`project:${pub.id}`, { publish: false }));
    const post = await createPost(blocker, { actingAs: "user", type: "TEXT", body: "Hello from the blocker", imageKeys: [] });
    const members = await createUser({ username: "membersonly" });
    await db.profile.update({ where: { userId: members.id }, data: { visibility: "MEMBERS" } });
    await db.tag.create({ data: { slug: "rust", name: "Rust" } });

    const entities: GatedEntity[] = [
      { kind: "user", username: "nobody", connections: false },
      { kind: "user", username: "owner", connections: false },
      { kind: "user", username: "blocker", connections: false },
      { kind: "user", username: "membersonly", connections: false },
      { kind: "user", username: "membersonly", connections: true },
      { kind: "project", slug: "nope" },
      { kind: "project", slug: "open-lab" },
      { kind: "project", slug: "closed-lab" },
      { kind: "project", slug: "old-lab" },
      { kind: "organization", slug: "nope" },
      { kind: "organization", slug: "acme-labs" },
      { kind: "organization", slug: "gone-inc" },
      { kind: "post", id: "nope" },
      { kind: "post", id: post.id },
      { kind: "opportunity", id: "nope" },
      { kind: "opportunity", id: openOpp.id },
      { kind: "opportunity", id: privOpp.id },
      { kind: "opportunity", id: draft.id },
      { kind: "opportunity", id: hiddenDraft.id },
      { kind: "tag", slug: "nope" },
      { kind: "tag", slug: "rust" },
    ];

    /** What the page itself decides (its `notFound()` conditions). */
    const pageShows = async (e: GatedEntity, viewer: Viewer | null) => {
      switch (e.kind) {
        case "user": {
          const p = await getPublicProfile(viewer, e.username);
          return !!p && !(e.connections && p.restricted);
        }
        case "project":
          return !!(await getProjectPage(viewer, e.slug));
        case "organization":
          return !!(await getOrganizationPage(viewer, e.slug));
        case "post":
          return !!(await getPost(viewer, e.id));
        case "opportunity":
          return !!(await getOpportunity(viewer, e.id));
        case "tag":
          return !!(await getTagBySlug(e.slug));
      }
    };

    const seen = new Map<string, boolean>();
    for (const u of [null, owner, outsider, mod, teammate]) {
      const token = await tokenOf(u);
      for (const e of entities) {
        const gate = await isEntityVisible(e, token);
        expect(gate, `${u?.username ?? "anon"} ${JSON.stringify(e)}`).toBe(await pageShows(e, token ? await viewerFromSessionToken(token) : null));
        seen.set(`${u?.username ?? "anon"} ${JSON.stringify(e)}`, gate);
      }
    }

    // Spot-check that the cases above exercise both outcomes.
    const at = (who: string, e: GatedEntity) => seen.get(`${who} ${JSON.stringify(e)}`);
    expect(at("anon", { kind: "project", slug: "closed-lab" })).toBe(false);
    expect(at("owner", { kind: "project", slug: "closed-lab" })).toBe(true);
    expect(at("moddy", { kind: "project", slug: "old-lab" })).toBe(true);
    expect(at("outsider", { kind: "project", slug: "old-lab" })).toBe(false);
    expect(at("outsider", { kind: "user", username: "blocker", connections: false })).toBe(false);
    expect(at("outsider", { kind: "post", id: post.id })).toBe(false);
    expect(at("anon", { kind: "post", id: post.id })).toBe(true);
    expect(at("anon", { kind: "user", username: "membersonly", connections: false })).toBe(true);
    expect(at("anon", { kind: "user", username: "membersonly", connections: true })).toBe(false);
    expect(at("outsider", { kind: "opportunity", id: draft.id })).toBe(false);
    expect(at("anon", { kind: "opportunity", id: privOpp.id })).toBe(false);
    expect(at("owner", { kind: "opportunity", id: privOpp.id })).toBe(true);
    expect(at("owner", { kind: "opportunity", id: draft.id })).toBe(true);
    expect(at("teammate", { kind: "opportunity", id: privOpp.id })).toBe(true);
    expect(at("teammate", { kind: "opportunity", id: hiddenDraft.id })).toBe(false);
    expect(at("outsider", { kind: "opportunity", id: privOpp.id })).toBe(false);
    expect(at("anon", { kind: "organization", slug: "gone-inc" })).toBe(false);
  });

  it("ignores invalid or oversized session tokens", async () => {
    await createProject(await createUser({ username: "owner" }), projectInput("closed-lab", { visibility: "PRIVATE" }));
    expect(await isEntityVisible({ kind: "project", slug: "closed-lab" }, "x".repeat(200))).toBe(false);
    expect(await isEntityVisible({ kind: "project", slug: "closed-lab" }, "not-a-session")).toBe(false);
  });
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
