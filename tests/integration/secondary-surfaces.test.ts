import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { blockUser, follow } from "@/server/social/graph";
import { addComment, createPost, listLikers, toggleLike } from "@/server/posts";
import { createProject, getProjectPage } from "@/server/projects";
import { createOrganization, getOrganizationPage } from "@/server/organizations";
import { createOpportunity, getOpportunity } from "@/server/opportunities";
import { recommendCandidates, suggestCandidatesFor } from "@/server/matching";
import { getPublicProfile } from "@/server/profiles";
import { applyToOpportunity, listReceivedApplications } from "@/server/applications";
import { requestPartnership } from "@/server/partnerships";
import { createUser, drainJobs, resetDb, setSkills, viewerOf } from "../helpers";

// SEC-08: blocks and visibility settings apply on secondary surfaces too.

const post = (body: string, extra: Record<string, unknown> = {}) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [], ...extra });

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
  skills: ["React", "TypeScript", "Frontend"],
  topics: ["Education"],
  publish: true,
  ...extra,
});

describe("SEC-08: block and visibility gaps on secondary surfaces", () => {
  beforeEach(resetDb);

  it("F-05: sharing a share re-checks blocks and visibility on the original", async () => {
    const a = await createUser();
    const b = await createUser();
    const c = await createUser();
    const original = await createPost(a, post("Original thoughts from A"));
    const share = await createPost(c, post("Look at this", { repostOfId: original.id }));
    await blockUser(a, b.id);
    await expect(createPost(b, post("Sharing it on", { repostOfId: share.id }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await db.post.findUniqueOrThrow({ where: { id: original.id } })).shareCount).toBe(1);

    // A deleted original can't be re-shared through an older share either.
    const d = await createUser();
    await db.post.update({ where: { id: original.id }, data: { status: "DELETED" } });
    await expect(createPost(d, post("Sharing it on", { repostOfId: share.id }))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("F-06: only publicly visible opportunities that the acting identity manages can be attached", async () => {
    const owner = await createUser();
    const other = await createUser();
    const project = await createProject(owner, projectInput("study-ai"));
    const opp = await createOpportunity(owner, oppInput(`project:${project.id}`), { announce: false });

    await expect(createPost(other, post("Join us!", { type: "OPPORTUNITY", opportunityId: opp.id }))).rejects.toMatchObject({ code: "VALIDATION" });
    await createPost(owner, post("Join us!", { type: "OPPORTUNITY", opportunityId: opp.id }));
    await createPost(owner, post("Join us!", { actingAs: `project:${project.id}`, type: "OPPORTUNITY", opportunityId: opp.id }));

    // Another identity of the same person doesn't own it.
    const org = await createOrganization(owner, { name: "Acme", slug: "acme-co", type: "COMPANY", tags: [] });
    await expect(createPost(owner, post("Join us!", { actingAs: `org:${org.id}`, type: "OPPORTUNITY", opportunityId: opp.id }))).rejects.toMatchObject({ code: "VALIDATION" });

    // Once the project is private the opportunity is no longer publicly visible.
    await db.project.update({ where: { id: project.id }, data: { visibility: "PRIVATE" } });
    await expect(createPost(owner, post("Join us!", { type: "OPPORTUNITY", opportunityId: opp.id }))).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("F-08: the org page lists PRIVATE projects only to org EDITOR+ and the project's members", async () => {
    const owner = await createUser();
    const editor = await createUser();
    const member = await createUser();
    const teamMember = await createUser();
    const outsider = await createUser();
    const org = await createOrganization(owner, { name: "Acme", slug: "acme-co", type: "COMPANY", tags: [] });
    await db.organizationMember.createMany({
      data: [
        { organizationId: org.id, userId: editor.id, role: "EDITOR" },
        { organizationId: org.id, userId: member.id, role: "MEMBER" },
        { organizationId: org.id, userId: teamMember.id, role: "MEMBER" },
      ],
    });
    const secret = await createProject(owner, projectInput("secret-lab", { visibility: "PRIVATE", organizationId: org.id }));
    await createProject(owner, projectInput("open-lab", { organizationId: org.id }));
    await db.projectMember.create({ data: { projectId: secret.id, userId: teamMember.id, role: "MEMBER" } });

    const slugs = async (u: Awaited<ReturnType<typeof createUser>> | null) =>
      (await getOrganizationPage(u ? viewerOf(u) : null, "acme-co"))!.projects.map((p) => p.slug).sort();
    expect(await slugs(owner)).toEqual(["open-lab", "secret-lab"]);
    expect(await slugs(editor)).toEqual(["open-lab", "secret-lab"]);
    expect(await slugs(teamMember)).toEqual(["open-lab", "secret-lab"]);
    expect(await slugs(member)).toEqual(["open-lab"]);
    expect(await slugs(outsider)).toEqual(["open-lab"]);
    expect(await slugs(null)).toEqual(["open-lab"]);
  });

  it("F-09: likers, member lists and suggested people drop users blocked either way", async () => {
    const viewer = await createUser();
    const blocked = await createUser({ username: "blocked-one" });
    const fine = await createUser({ username: "fine-one" });

    // Likers.
    const p = await createPost(fine, post("Something worth liking"));
    await toggleLike(blocked, p.id);
    await toggleLike(fine, p.id);
    await blockUser(blocked, viewer.id); // blocked by the other side: still hidden
    const likers = (u: Awaited<ReturnType<typeof createUser>> | null) => listLikers(u ? viewerOf(u) : null, p.id).then((r) => r.map((l) => l.user.username).sort());
    expect(await likers(viewer)).toEqual(["fine-one"]);
    expect(await likers(null)).toEqual(["blocked-one", "fine-one"]);

    // Project and org member lists.
    const project = await createProject(fine, projectInput("team-lab"));
    const org = await createOrganization(fine, { name: "Acme", slug: "acme-co", type: "COMPANY", tags: [] });
    await db.projectMember.create({ data: { projectId: project.id, userId: blocked.id, role: "MEMBER" } });
    await db.organizationMember.create({ data: { organizationId: org.id, userId: blocked.id, role: "MEMBER" } });
    expect((await getProjectPage(viewerOf(viewer), "team-lab"))!.project.members.map((m) => m.user.username)).toEqual(["fine-one"]);
    expect((await getOrganizationPage(viewerOf(viewer), "acme-co"))!.org.members.map((m) => m.user.username)).toEqual(["fine-one"]);
    expect((await getProjectPage(null, "team-lab"))!.project.members).toHaveLength(2);

    // Suggested people on the opportunity page.
    const manager = await createUser();
    await setSkills(blocked, ["React", "TypeScript", "Frontend"]);
    await setSkills(fine, ["React", "TypeScript", "Frontend"]);
    const opp = await createOpportunity(manager, oppInput("user"), { announce: false });
    await blockUser(manager, blocked.id);
    expect((await recommendCandidates(opp.id, [manager.id])).map((c) => c.user.username).sort()).toEqual(["blocked-one", "fine-one"]);
    expect((await suggestCandidatesFor(manager.id, opp.id)).map((c) => c.user.username)).toEqual(["fine-one"]);
  });

  it("F-09: applications respect blocks with any manager, and the received list hides blocked applicants", async () => {
    const owner = await createUser();
    const editor = await createUser();
    const applicant = await createUser({ username: "applicant-x" });
    const other = await createUser({ username: "applicant-y" });
    const project = await createProject(owner, projectInput("hiring-lab"));
    await db.projectMember.create({ data: { projectId: project.id, userId: editor.id, role: "EDITOR" } });
    const opp = await createOpportunity(owner, oppInput(`project:${project.id}`), { announce: false });
    const msg = { message: "I would love to help with the React interface." };

    // Already applied, then a (non-creator) manager blocks: hidden from that manager's received list only.
    await applyToOpportunity(applicant, { opportunityId: opp.id, ...msg });
    await applyToOpportunity(other, { opportunityId: opp.id, ...msg });
    await blockUser(editor, applicant.id);
    expect((await listReceivedApplications(editor)).map((a) => a.applicant.username)).toEqual(["applicant-y"]);
    expect((await listReceivedApplications(owner)).map((a) => a.applicant.username).sort()).toEqual(["applicant-x", "applicant-y"]);

    // A new application is refused when blocked either way with any manager, not just the creator.
    const opp2 = await createOpportunity(owner, oppInput(`project:${project.id}`, { title: "Second frontend role" }), { announce: false });
    await expect(applyToOpportunity(applicant, { opportunityId: opp2.id, ...msg })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // The detail page applies the same rule.
    expect(await getOpportunity(viewerOf(applicant), opp2.id)).toBeNull();
    expect(await getOpportunity(viewerOf(other), opp2.id)).not.toBeNull();
    await applyToOpportunity(other, { opportunityId: opp2.id, ...msg });
  });

  it("F-09: no replying into a comment thread of someone blocked either way", async () => {
    const author = await createUser();
    const starter = await createUser();
    const replier = await createUser();
    const blocked = await createUser();
    const p = await createPost(author, post("Open discussion"));
    const top = await addComment(starter, { postId: p.id, body: "Thread starter" });
    const reply = await addComment(replier, { postId: p.id, parentId: top.id, body: "A reply" });
    await blockUser(starter, blocked.id);
    await expect(addComment(blocked, { postId: p.id, parentId: top.id, body: "Sneaky reply" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Replying to a reply lands in the starter's thread too.
    await expect(addComment(blocked, { postId: p.id, parentId: reply.id, body: "Sneaky reply" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Top-level comments on a third party's post are still fine.
    await addComment(blocked, { postId: p.id, body: "My own comment" });
    await addComment(author, { postId: p.id, parentId: reply.id, body: "Unblocked reply" });
  });

  it("F-09: partnership requests are refused when blocked with one of the target's admins", async () => {
    const a = await createUser();
    const b = await createUser();
    const c = await createUser();
    const pa = await createProject(a, projectInput("alpha-lab"));
    const pb = await createProject(b, projectInput("beta-lab"));
    const pc = await createProject(c, projectInput("gamma-lab"));
    await blockUser(b, a.id);
    await expect(requestPartnership(a, { projectId: pa.id }, { projectId: pb.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.partnership.count()).toBe(0);
    await requestPartnership(a, { projectId: pa.id }, { projectId: pc.id });
    expect(await db.partnership.count()).toBe(1);
  });

  it("F-10: a hidden location doesn't influence or explain candidate suggestions", async () => {
    const manager = await createUser();
    const cand = await createUser({ username: "lisboeta" });
    await setSkills(cand, ["React", "TypeScript", "Frontend"], { location: "Lisbon, Portugal" });
    const opp = await createOpportunity(manager, oppInput("user", { workMode: "ONSITE", location: "Lisbon" }), { announce: false });

    const reasons = async () => (await suggestCandidatesFor(manager.id, opp.id)).find((c) => c.user.username === "lisboeta")?.match.reasons.map((r) => r.text) ?? [];
    expect(await reasons()).toContain("Based near Lisbon");
    await db.profile.update({ where: { userId: cand.id }, data: { showLocation: false } });
    const hidden = await reasons();
    expect(hidden.some((t) => t.startsWith("Based near"))).toBe(false);
  });

  it("F-11: followers and following are gated by the connections audience", async () => {
    const target = await createUser({ username: "private-net" });
    const stranger = await createUser();
    await db.profile.update({ where: { userId: target.id }, data: { connectionsVisible: "ONLY_ME" } });
    const asStranger = await getPublicProfile(viewerOf(stranger), "private-net");
    expect(asStranger && !asStranger.restricted && asStranger.networkVisible).toBe(false);
    const asSelf = await getPublicProfile(viewerOf(target), "private-net");
    expect(asSelf && !asSelf.restricted && asSelf.networkVisible).toBe(true);
    await db.profile.update({ where: { userId: target.id }, data: { connectionsVisible: "EVERYONE" } });
    const asAnon = await getPublicProfile(null, "private-net");
    expect(asAnon && !asAnon.restricted && asAnon.networkVisible).toBe(true);
  });

  it("F-20: posting as a PRIVATE project skips follower fan-out and mention excerpts", async () => {
    const owner = await createUser();
    const fan = await createUser();
    const mentioned = await createUser({ username: "outsider" });
    const project = await createProject(owner, projectInput("quiet-lab"));
    await follow(fan, { projectId: project.id });
    await db.project.update({ where: { id: project.id }, data: { visibility: "PRIVATE" } });

    await createPost(owner, post("Secret roadmap details, ping @outsider", { actingAs: `project:${project.id}` }));
    await drainJobs(); // follower and mention notifications are background jobs
    expect(await db.notification.count({ where: { userId: fan.id, type: "ENTITY_UPDATE" } })).toBe(0);
    const mention = await db.notification.findFirstOrThrow({ where: { userId: mentioned.id, type: "MENTION" } });
    expect(mention.text).not.toContain("Secret roadmap");

    // Public projects still notify followers with the excerpt.
    await db.project.update({ where: { id: project.id }, data: { visibility: "PUBLIC" } });
    await createPost(owner, post("Public news, ping @outsider", { actingAs: `project:${project.id}` }));
    await drainJobs();
    expect(await db.notification.count({ where: { userId: fan.id, type: "ENTITY_UPDATE" } })).toBe(1);
    expect(await db.notification.count({ where: { userId: mentioned.id, type: "MENTION", text: { contains: "Public news" } } })).toBe(1);
  });
});
