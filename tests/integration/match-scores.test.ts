import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createOpportunity, updateOpportunity } from "@/server/opportunities";
import { searchOpportunities } from "@/server/search";
import { matchScoreStamp } from "@/server/match-scores";
import { loadMatchPerson } from "@/server/matching";
import { blockUser } from "@/server/social/graph";
import { createUser, resetDb, setSkills, viewerOf } from "../helpers";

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

describe("Best match sort (precomputed scores)", () => {
  beforeEach(resetDb);

  it("ranks every visible opportunity in SQL and paginates past 300", async () => {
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

    const first = await searchOpportunities(viewerOf(viewer), { sort: "match" });
    expect(first.hasMore).toBe(true);
    expect(first.items[0]?.id).toBe(fit.id);
    expect(first.items[0]?.match?.reasons[0]?.text).toMatch(/requested skills/);
    // Equal scores fall back to the most recently published.
    expect(first.items[1]?.title).toBe("Filler 319");
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(321);
    const stored = await db.opportunityMatchScore.findUniqueOrThrow({ where: { userId_opportunityId: { userId: viewer.id, opportunityId: fit.id } } });
    expect(stored.score).toBe(first.items[0]?.match?.score);

    const last = await searchOpportunities(viewerOf(viewer), { sort: "match", page: 17 });
    expect(last.items.map((o) => o.title)).toEqual(["Filler 0"]);
    expect(last.hasMore).toBe(false);

    // Scores are reused: a second search writes nothing new.
    const before = await db.opportunityMatchScore.findMany({ where: { userId: viewer.id }, select: { opportunityId: true, computedAt: true } });
    await searchOpportunities(viewerOf(viewer), { sort: "match", page: 2 });
    const after = await db.opportunityMatchScore.findMany({ where: { userId: viewer.id }, select: { opportunityId: true, computedAt: true } });
    expect(after).toEqual(expect.arrayContaining(before));
    expect(after).toHaveLength(before.length);
  });

  it("only scores the opportunities the filters can return, and keeps filters applied", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    await setSkills(viewer, ["React"]);
    const volunteer = await createOpportunity(owner, oppInput(["React"]), { announce: false });
    await createOpportunity(owner, oppInput(["React"], { collaborationType: "PAID", compensationType: "FIXED" }), { announce: false });
    const res = await searchOpportunities(viewerOf(viewer), { sort: "match", collaborationType: ["VOLUNTEER"] });
    expect(res.items.map((o) => o.id)).toEqual([volunteer.id]);
    expect(res.hasMore).toBe(false);
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(1);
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

    const res = await searchOpportunities(viewerOf(viewer), { sort: "match" });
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

    expect((await searchOpportunities(viewerOf(viewer), { sort: "match" })).items.map((o) => o.id)).toEqual([react.id, python.id]);
    await searchOpportunities(viewerOf(other), { sort: "match" });

    // Profile change: only the viewer's scores are dropped, then recomputed on the next search.
    await setSkills(viewer, ["Python"]);
    expect(await db.opportunityMatchScore.count({ where: { userId: viewer.id } })).toBe(0);
    expect(await db.opportunityMatchScore.count({ where: { userId: other.id } })).toBe(2);
    expect((await searchOpportunities(viewerOf(viewer), { sort: "match" })).items.map((o) => o.id)).toEqual([python.id, react.id]);

    // Opportunity change: only that opportunity's scores are dropped, for every member.
    await updateOpportunity(owner, python.id, oppInput(["Go"]));
    expect(await db.opportunityMatchScore.count({ where: { opportunityId: python.id } })).toBe(0);
    expect(await db.opportunityMatchScore.count({ where: { opportunityId: react.id } })).toBe(2);
    await updateOpportunity(owner, react.id, oppInput(["Python"]));
    expect((await searchOpportunities(viewerOf(viewer), { sort: "match" })).items.map((o) => o.id)).toEqual([react.id, python.id]);
  });

  it("ignores scores computed from outdated inputs, even when written after the invalidation", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    await setSkills(viewer, ["Python"]);
    const react = await createOpportunity(owner, oppInput(["React"]), { announce: false });
    const python = await createOpportunity(owner, oppInput(["Python"]), { announce: false });
    const oldStamp = matchScoreStamp((await loadMatchPerson(viewer.id))!);

    // A fill that read the old profile and wrote after the profile change deleted the rows.
    await setSkills(viewer, ["React"]);
    await db.opportunityMatchScore.create({ data: { userId: viewer.id, opportunityId: python.id, score: 100, stamp: oldStamp, opportunityUpdatedAt: python.updatedAt } });
    let res = await searchOpportunities(viewerOf(viewer), { sort: "match" });
    expect(res.items.map((o) => o.id)).toEqual([react.id, python.id]);
    const currentStamp = matchScoreStamp((await loadMatchPerson(viewer.id))!);
    let row = await db.opportunityMatchScore.findUniqueOrThrow({ where: { userId_opportunityId: { userId: viewer.id, opportunityId: python.id } } });
    expect(row).toMatchObject({ stamp: currentStamp, score: res.items[1]?.match?.score });

    // A fill that read the old opportunity and wrote after the edit deleted the rows.
    await updateOpportunity(owner, python.id, oppInput(["React", "Python"]));
    await db.opportunityMatchScore.create({ data: { userId: viewer.id, opportunityId: python.id, score: 1, stamp: currentStamp, opportunityUpdatedAt: python.updatedAt } });
    res = await searchOpportunities(viewerOf(viewer), { sort: "match" });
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

    const res = await searchOpportunities(viewerOf(viewer), { sort: "match" });
    expect(res.items.map((o) => o.id)).toEqual([react.id, python.id]);
    const row = await db.opportunityMatchScore.findUniqueOrThrow({ where: { userId_opportunityId: { userId: viewer.id, opportunityId: python.id } } });
    expect(row.stamp).toBe(matchScoreStamp((await loadMatchPerson(viewer.id))!));
    expect(row.score).toBe(res.items[1]?.match?.score);
  });
});
