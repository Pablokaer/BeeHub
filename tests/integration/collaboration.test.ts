import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createProject, getProjectPage, updateProject, suggestComplementaryProjects } from "@/server/projects";
import { createOrganization } from "@/server/organizations";
import { createOpportunity, getOpportunity, setOpportunityStatus } from "@/server/opportunities";
import { applyToOpportunity, listReceivedApplications, listSentApplications, updateApplicationStatus, withdrawApplication } from "@/server/applications";
import { quickSearch, searchOpportunities, searchOrganizations, searchPeople, searchPosts, searchProjects } from "@/server/search";
import { PAGE_SIZE } from "@/lib/constants";
import { recommendCandidates, recommendOpportunities } from "@/server/matching";
import { inviteToProject, respondToInvitation } from "@/server/invitations";
import { requestPartnership, respondToPartnership, partnershipsFor } from "@/server/partnerships";
import { canMessage, startConversation, sendMessage, listConversations } from "@/server/messaging";
import { createUser, drainJobs, resetDb, setSkills, viewerOf } from "../helpers";
import { required } from "@/lib/invariant";

const projectInput = (slug: string, extra: Record<string, unknown> = {}) => ({
  name: `Project ${slug}`,
  slug,
  summary: "An AI assistant that helps students study better.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: ["Python", "PyTorch"],
  topics: ["Artificial Intelligence", "Education"],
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
  skills: ["React", "TypeScript", "Frontend"],
  topics: ["Artificial Intelligence"],
  publish: true,
  ...extra,
});

describe("Scenario A/B/E: projects, opportunities, discovery and applications", () => {
  beforeEach(resetDb);

  it("runs the full vertical flow end to end", async () => {
    const dev = await createUser({ name: "Dev Owner", username: "devowner" });
    const student = await createUser({ name: "Stu Dent", username: "student" });
    await setSkills(student, ["React", "TypeScript", "Frontend"], { availability: ["OPEN_TO_VOLUNTEER", "LOOKING_FOR_PROJECTS"], preferredCollabs: ["VOLUNTEER"], experienceLevel: "BEGINNER" });

    const project = await createProject(dev, projectInput("study-ai"));
    const opp = await createOpportunity(dev, oppInput(`project:${project.id}`));
    expect(opp.status).toBe("OPEN");
    // Publishing announces the opportunity in the feed and notifies strong matches (a background job).
    expect(await db.post.count({ where: { opportunityId: opp.id, type: "OPPORTUNITY" } })).toBe(1);
    await drainJobs();
    expect(await db.notification.count({ where: { userId: student.id, type: "OPPORTUNITY_MATCH" } })).toBe(1);

    // Scenario E: AI projects in prototype stage that need frontend developers.
    const projects = await searchProjects(viewerOf(student), { q: "assistant", category: ["AI_ML"], stage: ["PROTOTYPE"], lookingFor: ["frontend"] });
    expect(projects.items.map((p) => p.slug)).toEqual(["study-ai"]);
    expect((await searchProjects(null, { lookingFor: ["marketing"] })).items).toHaveLength(0);
    expect((await searchProjects(null, { beginnerFriendly: true, openSource: true })).items).toHaveLength(1);

    // "Best match" scores are computed by a background job that the first match search queues.
    await searchOpportunities(viewerOf(student), { sort: "match" });
    await drainJobs();
    const opps = await searchOpportunities(viewerOf(student), { skills: ["reactjs"], collaborationType: ["VOLUNTEER"], sort: "match" });
    expect(opps.items[0]?.id).toBe(opp.id);
    expect(opps.items[0]?.match?.score).toBeGreaterThan(60);

    const recs = await recommendOpportunities(student.id);
    expect(recs[0]?.opportunity.id).toBe(opp.id);
    expect(recs[0]?.match.reasons[0]?.text).toMatch(/requested skills/);
    const candidates = await recommendCandidates(opp.id, [dev.id]);
    expect(candidates.map((c) => c.user.username)).toContain("student");

    // Scenario A: apply, owner reviews, accepts → student joins the team.
    const app = await applyToOpportunity(student, { opportunityId: opp.id, message: "I'd love to help build the React interface!" });
    await expect(applyToOpportunity(student, { opportunityId: opp.id, message: "Applying a second time to check duplicates" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(applyToOpportunity(dev, { opportunityId: opp.id, message: "Owner should not be able to apply here" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await db.notification.count({ where: { userId: dev.id, type: "APPLICATION_RECEIVED" } })).toBe(1);

    const received = await listReceivedApplications(dev);
    expect(received).toHaveLength(1);
    expect(received[0]?.applicant.username).toBe("student");
    await expect(updateApplicationStatus(student, app.id, "ACCEPTED")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await updateApplicationStatus(dev, app.id, "IN_REVIEW");
    await updateApplicationStatus(dev, app.id, "ACCEPTED", { markFilled: true });
    await expect(updateApplicationStatus(dev, app.id, "RECEIVED")).rejects.toMatchObject({ code: "VALIDATION" });

    const member = await db.projectMember.findUnique({ where: { projectId_userId: { projectId: project.id, userId: student.id } } });
    expect(member).toMatchObject({ role: "MEMBER", opportunityId: opp.id });
    const sent = await listSentApplications(student);
    expect(sent[0]?.status).toBe("ACCEPTED");
    expect(sent[0]?.events.map((e) => e.toStatus)).toEqual(["RECEIVED", "IN_REVIEW", "ACCEPTED"]);
    expect(await db.notification.count({ where: { userId: student.id, type: "APPLICATION_STATUS" } })).toBe(2);
    expect((await db.opportunity.findUnique({ where: { id: opp.id } }))?.status).toBe("FILLED");
  });

  it("enforces closed opportunities, withdrawals and re-applications", async () => {
    const owner = await createUser();
    const a = await createUser();
    const opp = await createOpportunity(owner, oppInput("user"));
    const app = await applyToOpportunity(a, { opportunityId: opp.id, message: "Here is my application message." });
    await withdrawApplication(a, app.id);
    await applyToOpportunity(a, { opportunityId: opp.id, message: "Re-applying after withdrawing it." });
    await setOpportunityStatus(owner, opp.id, "CLOSED");
    const b = await createUser();
    await expect(applyToOpportunity(b, { opportunityId: opp.id, message: "Too late for this one, sadly." })).rejects.toThrow(/no longer accepting/);
    // Archiving keeps history.
    await setOpportunityStatus(owner, opp.id, "ARCHIVED");
    expect(await db.application.count({ where: { opportunityId: opp.id } })).toBe(1);
    expect((await searchOpportunities(null, {})).items).toHaveLength(0);
  });

  it("keeps private projects and their data out of public discovery", async () => {
    const owner = await createUser();
    const outsider = await createUser();
    const p = await createProject(owner, projectInput("secret-lab", { visibility: "PRIVATE" }));
    await expect(createOpportunity(owner, oppInput(`project:${p.id}`))).rejects.toThrow(/public/);
    await createOpportunity(owner, oppInput(`project:${p.id}`, { publish: false }));
    expect((await searchProjects(viewerOf(outsider), { q: "secret" })).items).toHaveLength(0);
    expect(await getProjectPage(viewerOf(outsider), "secret-lab")).toBeNull();
    expect(await getProjectPage(viewerOf(owner), "secret-lab")).not.toBeNull();
    expect((await searchOpportunities(null, {})).items).toHaveLength(0);
  });

  it("only lets authorized members edit and manage", async () => {
    const owner = await createUser();
    const editor = await createUser({ username: "eddie" });
    const stranger = await createUser();
    const p = await createProject(owner, projectInput("team-proj"));
    await expect(updateProject(stranger, p.id, projectInput("team-proj", { name: "Hacked" }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(inviteToProject(stranger, p.id, { username: "eddie", role: "MEMBER" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const inv = await inviteToProject(owner, p.id, { username: "eddie", role: "EDITOR", title: "Designer" });
    await expect(inviteToProject(owner, p.id, { username: "eddie", role: "EDITOR" })).rejects.toMatchObject({ code: "CONFLICT" });
    await respondToInvitation(editor, inv.id, true);
    await updateProject(editor, p.id, projectInput("team-proj", { name: "Renamed by editor" }));
    // Editors can't change the handle (owner only) or invite.
    await expect(updateProject(editor, p.id, projectInput("new-handle"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(inviteToProject(editor, p.id, { username: stranger.username, role: "MEMBER" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const page = await getProjectPage(null, "team-proj");
    expect(page?.project.name).toBe("Renamed by editor");
    expect(page?.project.members.map((m) => m.user.username)).toContain("eddie");
  });
});

describe("Scenario C: organizations looking for partners", () => {
  beforeEach(resetDb);

  it("lets one organization find another's partnership opportunity, apply and start a conversation", async () => {
    const alice = await createUser({ username: "alice" });
    const bruno = await createUser({ username: "bruno" });
    await db.profile.update({ where: { userId: alice.id }, data: { messagePermission: "CONNECTIONS" } });
    const acme = await createOrganization(alice, { name: "Acme Labs", slug: "acme-labs", type: "STARTUP", tags: ["Fintech"], description: "Payments startup" });
    const beta = await createOrganization(bruno, { name: "Beta Retail", slug: "beta-retail", type: "COMPANY", tags: ["E-commerce"] });
    const opp = await createOpportunity(alice, oppInput(`org:${acme.id}`, {
      title: "Commercial partner for payments rollout",
      description: "Looking for retail companies to pilot our payment product together.",
      category: "PARTNERSHIP", collaborationType: "BUSINESS_PARTNERSHIP", skills: ["Business Development"], topics: ["Fintech"],
    }));

    const found = await searchOpportunities(viewerOf(bruno), { collaborationType: ["BUSINESS_PARTNERSHIP"], owner: "org" });
    expect(found.items.map((o) => o.id)).toEqual([opp.id]);

    expect(await canMessage(bruno.id, alice.id)).toMatchObject({ allowed: false });
    await expect(applyToOpportunity(bruno, { opportunityId: opp.id, message: "Beta Retail would like to pilot this.", organizationId: acme.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await applyToOpportunity(bruno, { opportunityId: opp.id, message: "Beta Retail would like to pilot this.", organizationId: beta.id });
    // An application opens the conversation channel even with "connections only".
    expect(await canMessage(bruno.id, alice.id)).toMatchObject({ allowed: true });
    const convId = await startConversation(bruno, alice.id);
    expect(await startConversation(bruno, alice.id)).toBe(convId);
    await sendMessage(bruno, convId, "Hi Alice, shall we schedule a call?");
    const inbox = await listConversations(alice);
    expect(inbox[0]).toMatchObject({ id: convId, unread: true });
    expect(inbox[0]?.other?.username).toBe("bruno");
  });
});

describe("Scenario G: project partnerships", () => {
  beforeEach(resetDb);

  it("establishes a partnership visible on both projects and prevents duplicates", async () => {
    const a = await createUser();
    const b = await createUser();
    const ai = await createProject(a, projectInput("ai-core", { tech: ["Python"] }));
    const web = await createProject(b, projectInput("web-ui", { category: "WEB", tech: ["React", "TypeScript"], topics: ["Frontend"] }));
    await setSkills(b, ["React"]);
    await createOpportunity(a, oppInput(`project:${ai.id}`, { skills: ["React"] }));
    const suggestions = await suggestComplementaryProjects(ai.id);
    expect(suggestions[0]?.project.slug).toBe("web-ui");
    expect(suggestions[0]?.covers).toContain("React");

    const stranger = await createUser();
    await expect(requestPartnership(stranger, { projectId: ai.id }, { projectId: web.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const req = await requestPartnership(a, { projectId: ai.id }, { projectId: web.id }, "Let's combine AI with your UI");
    await expect(requestPartnership(a, { projectId: ai.id }, { projectId: web.id })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(respondToPartnership(a, req.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await respondToPartnership(b, req.id, true);
    const fromAi = await partnershipsFor({ projectId: ai.id }, "ACTIVE");
    const fromWeb = await partnershipsFor({ projectId: web.id }, "ACTIVE");
    expect(fromAi.map((p) => p.other.slug)).toEqual(["web-ui"]);
    expect(fromWeb.map((p) => p.other.slug)).toEqual(["ai-core"]);
    expect((await getProjectPage(null, "web-ui"))?.partners).toHaveLength(1);
    // A mirrored request is not a second row.
    await expect(requestPartnership(b, { projectId: web.id }, { projectId: ai.id })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await db.partnership.count()).toBe(1);
  });
});

describe("people discovery privacy", () => {
  beforeEach(resetDb);

  it("respects searchable, visibility and hidden location", async () => {
    const viewer = await createUser();
    const a = await createUser({ name: "Rita React" });
    const b = await createUser({ name: "Hidden Hugo" });
    await setSkills(a, ["React"], { location: "Lisbon", availability: ["OPEN_TO_PAID_WORK"] });
    await setSkills(b, ["React"], { location: "Lisbon" });
    await db.profile.update({ where: { userId: b.id }, data: { searchable: false } });
    await db.profile.update({ where: { userId: a.id }, data: { showLocation: false } });
    const all = await searchPeople(viewerOf(viewer), { skills: ["react"] });
    expect(all.items.map((u) => u.id)).toEqual([a.id]);
    // A hidden location can't be used to find someone.
    expect((await searchPeople(viewerOf(viewer), { location: "Lisbon" })).items).toHaveLength(0);
    expect((await searchPeople(viewerOf(viewer), { availability: ["OPEN_TO_PAID_WORK"], skills: ["react"] })).items).toHaveLength(1);
    const op = await getOpportunity(null, "missing");
    expect(op).toBeNull();
  });
});

describe("positions on opportunities", () => {
  beforeEach(resetDb);
  it("stores the position, defaults the title to it and filters by it", async () => {
    const owner = await createUser({ name: "Pat Publisher" });
    const viewer = await createUser();
    const fe = await createOpportunity(owner, oppInput("user", { title: undefined }));
    expect(fe.position).toBe("frontend-developer");
    expect(fe.title).toBe("Frontend developer");
    await createOpportunity(owner, oppInput("user", { position: "seo-specialist", title: "SEO for our launch", category: "MARKETING", skills: ["SEO"] }));
    await createOpportunity(owner, oppInput("user", { position: "ai-engineer", title: "Build our RAG pipeline", skills: ["Python"] }));

    const byPosition = await searchOpportunities(viewerOf(viewer), { position: ["seo-specialist", "ai-engineer"] });
    expect(byPosition.items.map((o) => o.position).sort()).toEqual(["ai-engineer", "seo-specialist"]);
    // Free text also finds positions through their aliases.
    const byAlias = await searchOpportunities(viewerOf(viewer), { q: "genai" });
    expect(byAlias.items.map((o) => o.position)).toEqual(["ai-engineer"]);
    // Unknown ids in the URL are ignored rather than matching nothing.
    expect((await searchOpportunities(viewerOf(viewer), { position: ["nope"] })).items).toHaveLength(3);
  });

  it("rejects an unknown position in the service", async () => {
    const owner = await createUser();
    await expect(createOpportunity(owner, oppInput("user", { position: "chief-vibes-officer" }))).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("search pagination without COUNT", () => {
  beforeEach(resetDb);

  it("reports hasMore from one look-ahead row instead of a total", async () => {
    const base = new Date("2026-01-01T00:00:00Z").getTime();
    await db.organization.createMany({
      data: Array.from({ length: PAGE_SIZE + 1 }, (_, i) => ({ slug: `paged-org-${i}`, name: `Paged Org ${i}`, updatedAt: new Date(base + i * 1000) })),
    });
    const first = await searchOrganizations({ q: "paged" });
    expect(first).not.toHaveProperty("total");
    expect(first.items).toHaveLength(PAGE_SIZE);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await searchOrganizations({ q: "paged", cursor: required(first.nextCursor, "next page cursor") });
    expect(second.items.map((o) => o.slug)).toEqual(["paged-org-0"]);
    expect(second.page).toBe(2);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
    // An exactly full last page has no next page.
    await db.organization.delete({ where: { slug: "paged-org-0" } });
    expect((await searchOrganizations({ q: "paged" })).hasMore).toBe(false);

    // The overview shows four of each kind and only says whether there are more.
    const quick = await quickSearch(null, "paged");
    expect(quick.organizations).toHaveLength(4);
    expect(quick.more).toEqual({ people: false, projects: false, organizations: true, opportunities: false });
    expect(quick).not.toHaveProperty("totals");
  });

  it("issues no COUNT query on the search path", async () => {
    const spy = vi.spyOn(db.organization, "count");
    const users = vi.spyOn(db.user, "count");
    const projects = vi.spyOn(db.project, "count");
    const opps = vi.spyOn(db.opportunity, "count");
    const posts = vi.spyOn(db.post, "count");
    await quickSearch(null, "anything");
    expect([spy, users, projects, opps, posts].map((s) => s.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
    vi.restoreAllMocks();
  });
});

describe("keyset cursors on search", () => {
  beforeEach(resetDb);

  /** Follows nextCursor from the first page to the last and returns every page. */
  async function allPages<T extends { hasMore: boolean; nextCursor?: string | null }>(fetch: (page: { cursor?: string }) => Promise<T>) {
    const pages: T[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const p = await fetch(cursor === undefined ? {} : { cursor });
      pages.push(p);
      if (!p.nextCursor) break;
      cursor = p.nextCursor;
    }
    return pages;
  }
  const byIdDesc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);

  it("pages stably when rows share the same timestamp or name", async () => {
    const same = new Date("2026-02-02T10:00:00.000Z");
    const n = PAGE_SIZE * 2 + 5;
    await db.organization.createMany({ data: Array.from({ length: n }, (_, i) => ({ slug: `tie-org-${i}`, name: `Tie Org ${i}`, updatedAt: same })) });
    const orgPages = await allPages((page) => searchOrganizations({ q: "tie", ...page }));
    expect(orgPages.map((p) => [p.page, p.items.length, p.hasMore])).toEqual([[1, PAGE_SIZE, true], [2, PAGE_SIZE, true], [3, 5, false]]);
    const orgIds = orgPages.flatMap((p) => p.items.map((o) => o.id));
    expect(new Set(orgIds).size).toBe(n);
    expect(orgIds).toEqual([...orgIds].sort(byIdDesc));

    await db.project.createMany({
      data: Array.from({ length: n }, (_, i) => ({ slug: `tie-proj-${i}`, name: "Tie project", summary: "Same name, same time.", createdAt: same, updatedAt: same })),
    });
    for (const sort of ["recent", "new", "name"] as const) {
      const ids = (await allPages((page) => searchProjects(null, { q: "tie", sort, ...page }))).flatMap((p) => p.items.map((x) => x.id));
      expect(new Set(ids).size).toBe(n);
      expect(ids).toEqual(sort === "name" ? [...ids].sort() : [...ids].sort(byIdDesc));
    }

    const author = await createUser({ username: "tieposter" });
    await db.post.createMany({ data: Array.from({ length: n }, (_, i) => ({ authorId: author.id, body: `tiepost number ${i}`, createdAt: same })) });
    const postIds = (await allPages((page) => searchPosts(null, { q: "tiepost", ...page }))).flatMap((p) => p.items.map((x) => x.id));
    expect(new Set(postIds).size).toBe(n);
  });

  it("does not shift when a newer row arrives between pages", async () => {
    const base = new Date("2026-01-01T00:00:00Z").getTime();
    await db.organization.createMany({ data: Array.from({ length: PAGE_SIZE + 3 }, (_, i) => ({ slug: `shift-${i}`, name: `Shift ${i}`, updatedAt: new Date(base + i * 1000) })) });
    const first = await searchOrganizations({ q: "shift" });
    await db.organization.create({ data: { slug: "shift-new", name: "Shift new", updatedAt: new Date(base + 1e9) } });
    const second = await searchOrganizations({ q: "shift", cursor: required(first.nextCursor, "next page cursor") });
    expect(second.items.map((o) => o.slug)).toEqual(["shift-2", "shift-1", "shift-0"]);
  });

  it("sorts null deadlines last and pages through them", async () => {
    const owner = await createUser({ username: "deadlines" });
    const soon = new Date(Date.now() + 5 * 86_400_000);
    const later = new Date(Date.now() + 9 * 86_400_000);
    const published = new Date("2026-06-01T00:00:00.000Z");
    const row = (i: number, deadline: Date | null, publishedAt: Date | null = published) => ({
      title: `Deadline role ${i}`, description: "Help.", category: "ENGINEERING" as const, collaborationType: "VOLUNTEER" as const,
      status: "OPEN" as const, createdById: owner.id, deadline, publishedAt,
    });
    // Laid out so page boundaries land on awkward rows (PAGE_SIZE = 20; unpublished rows lead their deadline group):
    //   0-18  soon:  1 unpublished, 18 published
    //   19-38 later: 1 unpublished (last row of page 1), 19 published
    //   39-45 none:  1 unpublished (last row of page 2: null deadline and null publishedAt), 6 published
    await db.opportunity.createMany({
      data: [
        row(0, soon, null),
        ...Array.from({ length: 18 }, (_, i) => row(1 + i, soon)),
        row(100, later, null),
        ...Array.from({ length: 19 }, (_, i) => row(101 + i, later)),
        row(200, null, null),
        ...Array.from({ length: 6 }, (_, i) => row(201 + i, null)),
      ],
    });
    const all = (await db.opportunity.findMany({ select: { id: true } })).map((o) => o.id).sort();
    expect(all).toHaveLength(46);

    const pages = await allPages((page) => searchOpportunities(null, { q: "deadline", sort: "deadline", ...page }));
    expect(pages.map((p) => p.items.length)).toEqual([PAGE_SIZE, PAGE_SIZE, 6]);
    const items = pages.flatMap((p) => p.items);
    // No duplicates and no skips across the boundaries.
    expect(items.map((o) => o.id).sort()).toEqual(all);
    const rank = (d: Date | null) => (d === null ? 2 : d.getTime() === soon.getTime() ? 0 : 1);
    expect(items.map((o) => rank(o.deadline))).toEqual([...Array(19).fill(0), ...Array(20).fill(1), ...Array(7).fill(2)]);
    // The cursor rows: a dated row with no publishedAt, then a row with neither.
    expect([items[19]?.title, items[19]?.publishedAt]).toEqual(["Deadline role 100", null]);
    expect([items[39]?.title, items[39]?.deadline, items[39]?.publishedAt]).toEqual(["Deadline role 200", null, null]);
    expect(items[0]?.publishedAt).toBeNull();

    // "recent" puts the three unpublished rows first, so its first boundary also falls among tied publishedAt values.
    const recent = (await allPages((page) => searchOpportunities(null, { q: "deadline", ...page }))).flatMap((p) => p.items);
    expect(recent.map((o) => o.id).sort()).toEqual(all);
    expect(recent.slice(0, 3).map((o) => o.publishedAt)).toEqual([null, null, null]);
  });

  it("ignores cursors from another sort, tampered cursors and old page numbers", async () => {
    await db.project.createMany({
      data: Array.from({ length: PAGE_SIZE + 2 }, (_, i) => ({ slug: `cross-${i}`, name: `Cross ${String.fromCharCode(97 + i)}`, summary: "Cross sort." })),
    });
    const recentFirst = await searchProjects(null, { q: "cross", sort: "recent" });
    const nameFirst = await searchProjects(null, { q: "cross", sort: "name" });
    const foreign = await searchProjects(null, { q: "cross", sort: "name", cursor: required(recentFirst.nextCursor, "next page cursor") });
    expect(foreign.page).toBe(1);
    expect(foreign.items.map((p) => p.id)).toEqual(nameFirst.items.map((p) => p.id));

    for (const cursor of ["garbage", Buffer.from('{"s":"project:name","p":2,"k":[1,2]}').toString("base64url"), "%%%"]) {
      const r = await searchProjects(null, { q: "cross", sort: "name", cursor });
      expect(r.page).toBe(1);
      expect(r.items.map((p) => p.id)).toEqual(nameFirst.items.map((p) => p.id));
    }

    // A ?page= link from before cursors lands on the first page of a keyset sort: no listing reads a page number any more.
    const owner = await createUser({ username: "oldpage" });
    await db.opportunity.createMany({
      data: Array.from({ length: PAGE_SIZE + 1 }, (_, i) => ({ title: `Old page ${i}`, description: "x", category: "ENGINEERING" as const, collaborationType: "VOLUNTEER" as const, status: "OPEN" as const, createdById: owner.id, publishedAt: new Date() })),
    });
    const legacy = await searchOpportunities(null, { q: "old", ...({ page: 2 } as object) });
    expect(legacy.page).toBe(1);
    expect(legacy.items).toHaveLength(PAGE_SIZE);
  });
});
