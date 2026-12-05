import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { RATE_RULES, type RateRuleName } from "@/server/security/rate-limit";
import { createOpportunity, setOpportunityStatus, updateOpportunity } from "@/server/opportunities";
import { follow, unfollow, FOLLOW_NOTIFY_DEDUPE_MS } from "@/server/social/graph";
import { createPost, toggleLike } from "@/server/posts";
import { requestPartnership, respondToPartnership, PARTNERSHIP_RE_REQUEST_COOLDOWN_DAYS } from "@/server/partnerships";
import { createProject } from "@/server/projects";
import { createOrganization } from "@/server/organizations";
import { createUser, resetDb, setSkills } from "../helpers";

/** Member actions that notify others or claim handles (LAUNCH-08, #174). */

const DAY = 24 * 60 * 60;

const projectInput = (slug: string, extra: Record<string, unknown> = {}) => ({
  name: `Project ${slug}`,
  slug,
  summary: "A project used by the rate limit tests.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: [],
  topics: [],
  ...extra,
});

const oppInput = (extra: Record<string, unknown> = {}) => ({
  owner: "user",
  position: "frontend-developer",
  title: "Frontend developer for the rate limit tests",
  description: "Help us build the web interface in React and TypeScript. Beginners welcome.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: ["React"],
  topics: [],
  publish: true,
  ...extra,
});

const post = (body: string) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [] });

const keyOf = (rule: RateRuleName, subject: string) => `${rule}:${subject}`;

/** Spends a member's whole budget for a rule (far above any test multiplier). */
async function exhaust(rule: RateRuleName, subject: string) {
  const key = keyOf(rule, subject);
  await db.rateLimit.upsert({ where: { key }, create: { key, count: 1_000_000, windowStart: new Date() }, update: { count: 1_000_000, windowStart: new Date() } });
}

async function used(rule: RateRuleName, subject: string) {
  return (await db.rateLimit.findUnique({ where: { key: keyOf(rule, subject) } }))?.count ?? 0;
}

const limited = { code: "RATE_LIMITED" };

describe("rate limits on member actions that notify others", () => {
  beforeEach(resetDb);

  it("defines the documented budgets", () => {
    expect(RATE_RULES.opportunityPublish).toEqual({ limit: 10, windowSec: DAY });
    expect(RATE_RULES.follow).toEqual({ limit: 200, windowSec: DAY });
    expect(RATE_RULES.like).toEqual({ limit: 500, windowSec: 60 * 60 });
    expect(RATE_RULES.partnershipRequest).toEqual({ limit: 20, windowSec: DAY });
    expect(RATE_RULES.projectCreate).toEqual({ limit: 10, windowSec: DAY });
    expect(RATE_RULES.organizationCreate).toEqual({ limit: 10, windowSec: DAY });
    expect(RATE_RULES.profileUpdate).toEqual({ limit: 60, windowSec: 60 * 60 });
  });

  it("counts opportunity publishes on every path, but not drafts", async () => {
    const owner = await createUser();
    await createOpportunity(owner, oppInput());
    expect(await used("opportunityPublish", owner.id)).toBe(1);
    const draft = await createOpportunity(owner, oppInput({ publish: false }));
    expect(await used("opportunityPublish", owner.id)).toBe(1);

    await exhaust("opportunityPublish", owner.id);
    await expect(createOpportunity(owner, oppInput())).rejects.toMatchObject(limited);
    await expect(updateOpportunity(owner, draft.id, oppInput())).rejects.toMatchObject(limited);
    await expect(setOpportunityStatus(owner, draft.id, "OPEN")).rejects.toMatchObject(limited);
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
    expect(await db.opportunity.count({ where: { status: "OPEN" } })).toBe(1);
    // Drafts stay available.
    await expect(createOpportunity(owner, oppInput({ publish: false }))).resolves.toMatchObject({ status: "DRAFT" });
  });

  it("limits new follows, ignores repeats, and notifies once a day per follower", async () => {
    const [fan, target] = await Promise.all([createUser(), createUser()]);
    await follow(fan, { userId: target.id });
    await follow(fan, { userId: target.id }); // already following: no new row, no budget spent
    expect(await used("follow", fan.id)).toBe(1);

    await unfollow(fan, { userId: target.id });
    await follow(fan, { userId: target.id });
    await unfollow(fan, { userId: target.id });
    await follow(fan, { userId: target.id });
    const notifications = () => db.notification.count({ where: { userId: target.id, actorId: fan.id, type: "NEW_FOLLOWER" } });
    expect(await notifications()).toBe(1);

    // Outside the window the member hears about it again.
    await db.notification.updateMany({ where: { userId: target.id }, data: { createdAt: new Date(Date.now() - FOLLOW_NOTIFY_DEDUPE_MS - 60_000) } });
    await unfollow(fan, { userId: target.id });
    await follow(fan, { userId: target.id });
    expect(await notifications()).toBe(2);

    await unfollow(fan, { userId: target.id });
    await exhaust("follow", fan.id);
    await expect(follow(fan, { userId: target.id })).rejects.toMatchObject(limited);
    expect(await db.follow.count({ where: { followerId: fan.id } })).toBe(0);
  });

  it("limits likes and notifies the author once per liker and post", async () => {
    const [author, fan] = await Promise.all([createUser(), createUser()]);
    const p = await createPost(author, post("Something worth liking"));
    for (let i = 0; i < 3; i++) await toggleLike(fan, p.id); // like, unlike, like
    expect(await used("like", fan.id)).toBe(3);
    expect(await db.notification.count({ where: { userId: author.id, actorId: fan.id, type: "POST_LIKE" } })).toBe(1);

    await exhaust("like", fan.id);
    await expect(toggleLike(fan, p.id)).rejects.toMatchObject(limited);
    expect(await db.reaction.count({ where: { postId: p.id, userId: fan.id } })).toBe(1);
  });

  it("limits partnership requests, refuses private senders and waits after a decline (F-18)", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const [pa, pb] = await Promise.all([createProject(a, projectInput("side-a")), createProject(b, projectInput("side-b"))]);
    const secret = await createProject(a, projectInput("side-secret", { visibility: "PRIVATE" }));

    await expect(requestPartnership(a, { projectId: secret.id }, { projectId: pb.id })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await db.notification.count({ where: { userId: b.id, type: "PARTNERSHIP_REQUEST" } })).toBe(0);

    const r = await requestPartnership(a, { projectId: pa.id }, { projectId: pb.id });
    await respondToPartnership(b, r.id, false);
    await expect(requestPartnership(a, { projectId: pa.id }, { projectId: pb.id })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await db.notification.count({ where: { userId: b.id, type: "PARTNERSHIP_REQUEST" } })).toBe(1);

    const cooldownMs = PARTNERSHIP_RE_REQUEST_COOLDOWN_DAYS * DAY * 1000;
    await db.partnership.update({ where: { id: r.id }, data: { respondedAt: new Date(Date.now() - cooldownMs - 60_000) } });
    await expect(requestPartnership(a, { projectId: pa.id }, { projectId: pb.id })).resolves.toMatchObject({ accepted: false });
    expect(await used("partnershipRequest", a.id)).toBe(4);

    await exhaust("partnershipRequest", b.id);
    await expect(requestPartnership(b, { projectId: pb.id }, { projectId: pa.id })).rejects.toMatchObject(limited);
    expect((await db.partnership.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("PENDING");
  });

  it("lets the side that declined ask the other way right away", async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const [pa, pb] = await Promise.all([createProject(a, projectInput("ask-a")), createProject(b, projectInput("ask-b"))]);
    const r = await requestPartnership(a, { projectId: pa.id }, { projectId: pb.id });
    await respondToPartnership(b, r.id, false);
    await expect(requestPartnership(b, { projectId: pb.id }, { projectId: pa.id })).resolves.toMatchObject({ accepted: false });
  });

  it("limits project and organization creation before a handle is claimed", async () => {
    const owner = await createUser();
    await createProject(owner, projectInput("first-project"));
    await createOrganization(owner, { name: "First org", slug: "first-org", type: "STARTUP" as const, tags: [] });
    expect(await used("projectCreate", owner.id)).toBe(1);
    expect(await used("organizationCreate", owner.id)).toBe(1);

    await exhaust("projectCreate", owner.id);
    await exhaust("organizationCreate", owner.id);
    await expect(createProject(owner, projectInput("squatted-project"))).rejects.toMatchObject(limited);
    await expect(createOrganization(owner, { name: "Squat", slug: "squatted-org", type: "STARTUP" as const, tags: [] })).rejects.toMatchObject(limited);
    expect(await db.handle.count({ where: { handle: { in: ["squatted-project", "squatted-org"] } } })).toBe(0);
  });

  it("limits profile updates", async () => {
    const u = await createUser();
    await setSkills(u, ["React"]);
    expect(await used("profileUpdate", u.id)).toBe(1);
    await exhaust("profileUpdate", u.id);
    await expect(setSkills(u, ["Go"])).rejects.toMatchObject(limited);
  });
});
