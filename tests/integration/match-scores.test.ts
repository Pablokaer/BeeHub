import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createOpportunity, updateOpportunity } from "@/server/opportunities";
import { searchOpportunities, type OpportunityFilters } from "@/server/search";
import { enqueueMatchScoreFill, matchScoreStamp } from "@/server/match-scores";
import { loadMatchPerson } from "@/server/matching";
import { blockUser } from "@/server/social/graph";
import { required } from "@/lib/invariant";
import { createUser, drainJobs, resetDb, setSkills, viewerOf, type TestUser } from "../helpers";

const oppInput = (skills: string[], extra: Record<string, unknown> = {}) => ({
  owner: "user",
  position: "frontend-developer",
  title: `Developer with ${skills.join(", ")}`,
  description: "Help us build the product. Remote and flexible.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills,
  topics: [],
  publish: true,
  ...extra,
});

const fillJobs = (status?: "PENDING" | "DONE") => db.job.count({ where: { type: "fill-match-scores", ...(status ? { status } : {}) } });

/** A match search after the queued fill has run, as a member sees it on their next visit. */
async function ranked(viewer: TestUser, f: OpportunityFilters = {}) {
  await searchOpportunities(viewerOf(viewer), { ...f, sort: "match" });
  await drainJobs();
  const res = await searchOpportunities(viewerOf(viewer), { ...f, sort: "match" });
  expect(res.scoring).toBe(false);
  return res;
}

describe("Best match sort (precomputed scores)", () => {
  beforeEach(resetDb);

  it("fills scores on the job queue and pages past 300 with a keyset cursor", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    await setSkills(viewer, ["React", "TypeScript"]);
    const fit = await createOpportunity(owner, oppInput(["React", "TypeScript"]), { announce: false });
    // 320 newer opportunities that don't ask for the viewer's skills: the old in-memory sort
    // only looked at the 300 most recent, so it never saw the best match.
    const now = Date.now();
    await db.opportunity.createMany({
      data: Array.from({ length: 320 }, (_, i) => ({
        title: `Filler ${i}`,
        description: "General help wanted.",
        category: "OPERATIONS" as const,
        collaborationType: "VOLUNTEER" as const,
        status: "OPEN" as const,
        publishedAt: new Date(now + 60_000 + i * 1000),
      })),
    });
    await drainJobs();

    // The request only queues the fill: nothing is scored in it, and a second search queues nothing more.
    const pending = await searchOpportunities(viewerOf(viewer), { sort: "match" });
    expect(pending).toMatchObject({ scoring: true, items: [], hasMore: false });
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(0);
    await searchOpportunities(viewerOf(viewer), { sort: "match" });
    expect(await fillJobs("PENDING")).toBe(1);

    await drainJobs();
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(321);
    const first = await searchOpportunities(viewerOf(viewer), { sort: "match" });
    expect(first.scoring).toBe(false);
    expect(first.hasMore).toBe(true);
    expect(first.items[0]?.id).toBe(fit.id);
    expect(first.items[0]?.match?.reasons[0]?.text).toMatch(/requested skills/);
    // Equal scores fall back to the most recently published.
    expect(first.items[1]?.title).toBe("Filler 319");
    const stored = await db.opportunityMatchScore.findUniqueOrThrow({ where: { userId_opportunityId: { userId: viewer.id, opportunityId: fit.id } } });
    expect(stored.score).toBe(first.items[0]?.match?.score);

    // Follow the cursors to the end: every opportunity exactly once, in order.
    const seen = first.items.map((o) => o.id);
    let page = first;
    while (page.nextCursor) {
      page = await searchOpportunities(viewerOf(viewer), { sort: "match", cursor: page.nextCursor });
      seen.push(...page.items.map((o) => o.id));
    }
    expect(page.page).toBe(17);
    expect(page.items.map((o) => o.title)).toEqual(["Filler 0"]);
    expect(page.hasMore).toBe(false);
    expect(new Set(seen).size).toBe(321);

    // Scores are reused: later searches queue no fill and write nothing.
    const before = await db.opportunityMatchScore.findMany({ where: { userId: viewer.id }, select: { opportunityId: true, computedAt: true } });
    await searchOpportunities(viewerOf(viewer), { sort: "match", cursor: required(first.nextCursor, "page 2 cursor") });
    expect(await fillJobs("PENDING")).toBe(0);
    const after = await db.opportunityMatchScore.findMany({ where: { userId: viewer.id }, select: { opportunityId: true, computedAt: true } });
    expect(after).toEqual(expect.arrayContaining(before));
    expect(after).toHaveLength(before.length);
  });

  it("ignores a cursor minted for another sort", async () => {
    const viewer = await createUser();
    await setSkills(viewer, ["React"]);
    await db.opportunity.createMany({
      data: Array.from({ length: 21 }, (_, i) => ({ title: `Role ${i}`, description: "Help wanted.", category: "ENGINEERING" as const, collaborationType: "VOLUNTEER" as const, status: "OPEN" as const, publishedAt: new Date(Date.now() - i * 1000) })),
    });
    const recent = await searchOpportunities(viewerOf(viewer), { sort: "recent" });
    const res = await ranked(viewer, { cursor: required(recent.nextCursor, "recent cursor") });
    expect(res.page).toBe(1);
    expect(res.items).toHaveLength(20);
  });

  it("keeps the filters applied to the scored list", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    await setSkills(viewer, ["React"]);
    const volunteer = await createOpportunity(owner, oppInput(["React"]), { announce: false });
    await createOpportunity(owner, oppInput(["React"], { collaborationType: "PAID", compensationType: "FIXED" }), { announce: false });
    const res = await ranked(viewer, { collaborationType: ["VOLUNTEER"] });
    expect(res.items.map((o) => o.id)).toEqual([volunteer.id]);
    expect(res.hasMore).toBe(false);
    // The job scores every opportunity the member can see, so changing the filters needs no new fill.
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(2);
    expect((await searchOpportunities(viewerOf(viewer), { sort: "match" })).scoring).toBe(false);
  });

  it("never scores or returns opportunities from someone blocked either way", async () => {
    const viewer = await createUser();
    const blocked = await createUser();
    const blocker = await createUser();
    const owner = await createUser();
    await setSkills(viewer, ["React"]);
    await createOpportunity(blocked, oppInput(["React"]), { announce: false });
    await createOpportunity(blocker, oppInput(["React"]), { announce: false });
    const visible = await createOpportunity(owner, oppInput(["React"]), { announce: false });
    await blockUser(viewer, blocked.id);
    await blockUser(blocker, viewer.id);

    const res = await ranked(viewer);
    expect(res.items.map((o) => o.id)).toEqual([visible.id]);
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(1);
  });

  it("refreshes scores when the profile or the opportunity changes", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    const other = await createUser();
    await setSkills(viewer, ["React"]);
    await setSkills(other, ["React"]);
    const react = await createOpportunity(owner, oppInput(["React"]), { announce: false });
    const python = await createOpportunity(owner, oppInput(["Python"]), { announce: false });

    expect((await ranked(viewer)).items.map((o) => o.id)).toEqual([react.id, python.id]);
    await ranked(other);

    // Profile change: only the viewer's scores are dropped, and a refill is queued with the change.
    await setSkills(viewer, ["Python"]);
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(0);
    expect(await db.opportunityMatchScore.count({ where: { userId: other.id } })).toBe(2);
    expect(await fillJobs("PENDING")).toBe(1);
    await drainJobs();
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(2);
    expect((await searchOpportunities(viewerOf(viewer), { sort: "match" })).items.map((o) => o.id)).toEqual([python.id, react.id]);

    // Opportunity change: only that opportunity's scores are dropped, for every member.
    await updateOpportunity(owner, python.id, oppInput(["Go"]));
    expect(await db.opportunityMatchScore.count({ where: { opportunityId: python.id } })).toBe(0);
    expect(await db.opportunityMatchScore.count({ where: { opportunityId: react.id } })).toBe(2);
    await updateOpportunity(owner, react.id, oppInput(["Python"]));
    // Until the fill runs, the list holds what is scored and says it is incomplete.
    expect(await searchOpportunities(viewerOf(viewer), { sort: "match" })).toMatchObject({ scoring: true, items: [] });
    expect((await ranked(viewer)).items.map((o) => o.id)).toEqual([react.id, python.id]);
  });

  it("ignores scores computed from outdated inputs, even when written after the invalidation", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    await setSkills(viewer, ["Python"]);
    const react = await createOpportunity(owner, oppInput(["React"]), { announce: false });
    const python = await createOpportunity(owner, oppInput(["Python"]), { announce: false });
    const oldStamp = matchScoreStamp(required(await loadMatchPerson(viewer.id), "person"));

    // A fill that read the old profile and wrote after the profile change deleted the rows.
    await setSkills(viewer, ["React"]);
    await db.opportunityMatchScore.create({ data: { userId: viewer.id, opportunityId: python.id, score: 100, stamp: oldStamp, opportunityUpdatedAt: python.updatedAt } });
    let res = await ranked(viewer);
    expect(res.items.map((o) => o.id)).toEqual([react.id, python.id]);
    const currentStamp = matchScoreStamp(required(await loadMatchPerson(viewer.id), "person"));
    let row = await db.opportunityMatchScore.findUniqueOrThrow({ where: { userId_opportunityId: { userId: viewer.id, opportunityId: python.id } } });
    expect(row).toMatchObject({ stamp: currentStamp, score: res.items[1]?.match?.score });

    // A fill that read the old opportunity and wrote after the edit deleted the rows: the search
    // notices the outdated row and queues a fill, which rescores it.
    await updateOpportunity(owner, python.id, oppInput(["React", "Python"]));
    await db.opportunityMatchScore.create({ data: { userId: viewer.id, opportunityId: python.id, score: 1, stamp: currentStamp, opportunityUpdatedAt: python.updatedAt } });
    res = await ranked(viewer);
    const edited = await db.opportunity.findUniqueOrThrow({ where: { id: python.id } });
    row = await db.opportunityMatchScore.findUniqueOrThrow({ where: { userId_opportunityId: { userId: viewer.id, opportunityId: python.id } } });
    expect(row.opportunityUpdatedAt).toEqual(edited.updatedAt);
    expect(row.score).toBe(res.items.find((o) => o.id === python.id)?.match?.score);
    expect(row.score).toBeGreaterThan(1);
  });

  it("ignores scores from another scoring version", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    await setSkills(viewer, ["React"]);
    const react = await createOpportunity(owner, oppInput(["React"]), { announce: false });
    const python = await createOpportunity(owner, oppInput(["Python"]), { announce: false });
    await db.opportunityMatchScore.create({ data: { userId: viewer.id, opportunityId: python.id, score: 100, stamp: "0:stale:stale", opportunityUpdatedAt: python.updatedAt } });

    const res = await ranked(viewer);
    expect(res.items.map((o) => o.id)).toEqual([react.id, python.id]);
    const row = await db.opportunityMatchScore.findUniqueOrThrow({ where: { userId_opportunityId: { userId: viewer.id, opportunityId: python.id } } });
    expect(row.stamp).toBe(matchScoreStamp(required(await loadMatchPerson(viewer.id), "person")));
    expect(row.score).toBe(res.items[1]?.match?.score);
  });

  it("deduplicates waiting fills, releases the key once a fill starts, and skips inactive members", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    await createOpportunity(owner, oppInput(["React"]), { announce: false });
    await drainJobs();

    expect(await enqueueMatchScoreFill(viewer.id)).not.toBeNull();
    expect(await enqueueMatchScoreFill(viewer.id)).toBeNull();
    await drainJobs();
    // The finished job no longer holds the key, so a later change can queue a new fill.
    expect(await db.job.count({ where: { dedupeKey: `match-scores:${viewer.id}` } })).toBe(0);
    expect(await fillJobs("DONE")).toBe(1);
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(1);

    // A fill queued before the account was suspended writes nothing for it.
    await db.opportunityMatchScore.deleteMany({ where: { userId: viewer.id } });
    expect(await enqueueMatchScoreFill(viewer.id)).not.toBeNull();
    await db.user.update({ where: { id: viewer.id }, data: { status: "SUSPENDED" } });
    await drainJobs();
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(0);
  });
});
