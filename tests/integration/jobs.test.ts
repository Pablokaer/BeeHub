import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { enqueue } from "@/server/jobs/queue";
import { backoffMs, jobCountsByStatus, listDeadJobs, purgeDoneJobs, reclaimStuckJobs, runJobs } from "@/server/jobs/runner";
import { jobHandlers, type JobHandlers } from "@/server/jobs/registry";
import { addComment, createPost, deletePost } from "@/server/posts";
import { createOrganization } from "@/server/organizations";
import { createProject } from "@/server/projects";
import { createOpportunity, setOpportunityStatus } from "@/server/opportunities";
import { blockUser, follow } from "@/server/social/graph";
import { backgroundJobsOverview } from "@/server/moderation";
import { createUser, drainJobs, resetDb, setSkills, withRecentTwoFactor } from "../helpers";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Handlers where "notify-matching-members" runs `fn` instead (the payload type is irrelevant here). */
function withHandler(fn: (payload: { opportunityId: string }) => Promise<void>): JobHandlers {
  return { ...jobHandlers, "notify-matching-members": (p) => fn(p) };
}

const testJob = (id: string) => enqueue("notify-matching-members", { opportunityId: id, actorId: "x" });

describe("background job queue", () => {
  beforeEach(resetDb);

  it("notifies all 600 followers of an organization post through the worker", async () => {
    const owner = await createUser({ username: "orgowner" });
    const org = await createOrganization(owner, { name: "Big Org", slug: "big-org", type: "COMPANY", tags: [] });
    const followers = Array.from({ length: 600 }, (_, i) => ({ id: `fan${String(i).padStart(4, "0")}`, email: `fan${i}@example.test`, username: `fan${i}` }));
    await db.user.createMany({ data: followers });
    await db.follow.createMany({ data: followers.map((f) => ({ followerId: f.id, organizationId: org.id })) });
    // Rules still apply in the background: a suspended follower and a blocked one are skipped.
    await db.user.update({ where: { id: "fan0001" }, data: { status: "SUSPENDED" } });
    await db.block.create({ data: { blockerId: "fan0002", blockedId: owner.id } });

    const post = await createPost(owner, { actingAs: `org:${org.id}`, type: "TEXT", body: "Hello, everyone", imageKeys: [] });
    expect(await db.notification.count({ where: { type: "ENTITY_UPDATE" } })).toBe(0); // nothing inline

    const r = await drainJobs();
    expect(r).toMatchObject({ claimed: 2, done: 2, failed: 0, dead: 0 }); // two pages of 500
    const notified = await db.notification.findMany({ where: { type: "ENTITY_UPDATE", href: `/posts/${post.id}` }, select: { userId: true, text: true } });
    expect(notified).toHaveLength(598);
    expect(new Set(notified.map((n) => n.userId)).size).toBe(598);
    expect(notified.map((n) => n.userId)).not.toContain("fan0001");
    expect(notified.map((n) => n.userId)).not.toContain("fan0002");
    expect(notified[0]!.text).toBe("Big Org posted an update.");

    // Running a page again (a retry) creates no duplicates.
    await jobHandlers["notify-entity-followers"]({ postId: post.id, actorId: owner.id, entity: { kind: "org", organizationId: org.id } }, { jobId: "retry", attempt: 2, workerId: "test" });
    expect(await db.notification.count({ where: { type: "ENTITY_UPDATE" } })).toBe(598);
  });

  it("skips the follower fan-out when the post was deleted before the job runs", async () => {
    const owner = await createUser();
    const fan = await createUser();
    const org = await createOrganization(owner, { name: "Small Org", slug: "small-org", type: "COMPANY", tags: [] });
    await follow(fan, { organizationId: org.id });
    const post = await createPost(owner, { actingAs: `org:${org.id}`, type: "TEXT", body: "Oops", imageKeys: [] });
    await deletePost(owner, post.id);
    await drainJobs();
    expect(await db.notification.count({ where: { userId: fan.id, type: "ENTITY_UPDATE" } })).toBe(0);
  });

  it("leaves no job behind when the enqueueing transaction rolls back (outbox)", async () => {
    await expect(
      db.$transaction(async (tx) => {
        await enqueue("notify-matching-members", { opportunityId: "o", actorId: "a" }, { tx });
        expect(await tx.job.count()).toBe(1); // visible inside the transaction only
        throw new Error("domain change failed");
      }),
    ).rejects.toThrow("domain change failed");
    expect(await db.job.count()).toBe(0);
  });

  it("skips mention notifications when the post or comment was deleted or removed before the job runs", async () => {
    const author = await createUser({ username: "speaker" });
    const listener = await createUser({ username: "listener" });
    const deleted = await createPost(author, { actingAs: "user", type: "TEXT", body: "Deleted soon @listener", imageKeys: [] });
    await deletePost(author, deleted.id);
    const removed = await createPost(author, { actingAs: "user", type: "TEXT", body: "Removed soon @listener", imageKeys: [] });
    await db.post.update({ where: { id: removed.id }, data: { status: "REMOVED" } });
    const host = await createPost(author, { actingAs: "user", type: "TEXT", body: "A post", imageKeys: [] });
    const comment = await addComment(author, { postId: host.id, body: "Removed comment @listener" });
    await db.comment.update({ where: { id: comment.id }, data: { status: "REMOVED" } });
    const kept = await addComment(author, { postId: host.id, body: "Kept comment @listener" });
    await drainJobs();
    const rows = await db.notification.findMany({ where: { userId: listener.id, type: "MENTION" }, select: { href: true } });
    expect(rows).toEqual([{ href: `/posts/${host.id}#c-${kept.id}` }]);
  });

  it("re-checks the opportunity before notifying matches: closed or removed ones notify nobody", async () => {
    const owner = await createUser();
    const student = await createUser();
    await setSkills(student, ["React", "TypeScript", "Frontend"], { availability: ["OPEN_TO_VOLUNTEER", "LOOKING_FOR_PROJECTS"], preferredCollabs: ["VOLUNTEER"], experienceLevel: "BEGINNER" });
    const project = await createProject(owner, { name: "Study AI", slug: "study-ai", summary: "An AI assistant that helps students study better.", category: "AI_ML", stage: "PROTOTYPE", visibility: "PUBLIC", isOpenSource: true, acceptsBeginners: true, tech: ["Python"], topics: ["Education"] });
    const input = {
      owner: `project:${project.id}`, position: "frontend-developer", title: "Frontend developer for our study assistant",
      description: "Help us build the web interface in React and TypeScript. Beginners welcome.", category: "ENGINEERING" as const,
      collaborationType: "VOLUNTEER" as const, workMode: "REMOTE" as const, compensationType: "NONE" as const,
      skills: ["React", "TypeScript", "Frontend"], topics: ["Artificial Intelligence"], publish: true,
    };
    const closed = await createOpportunity(owner, input);
    await setOpportunityStatus(owner, closed.id, "CLOSED");
    const removed = await createOpportunity(owner, input);
    await db.opportunity.update({ where: { id: removed.id }, data: { status: "REMOVED" } });
    const open = await createOpportunity(owner, input);
    expect(await db.job.count({ where: { type: "notify-matching-members" } })).toBe(3);
    await drainJobs();
    const rows = await db.notification.findMany({ where: { userId: student.id, type: "OPPORTUNITY_MATCH" }, select: { href: true } });
    expect(rows).toEqual([{ href: `/opportunities/${open.id}` }]); // the open one proves the student matches
  });

  it("delivers mention notifications in the background, respecting blocks", async () => {
    const author = await createUser({ username: "writer" });
    const friend = await createUser({ username: "friendly" });
    const blocker = await createUser({ username: "blocker" });
    await blockUser(blocker, author.id);
    const post = await createPost(author, { actingAs: "user", type: "TEXT", body: "Hi @friendly and @blocker and @writer", imageKeys: [] });
    await drainJobs();
    const rows = await db.notification.findMany({ where: { type: "MENTION" }, select: { userId: true, href: true } });
    expect(rows).toEqual([{ userId: friend.id, href: `/posts/${post.id}` }]);
  });

  it("retries with exponential backoff, then marks the job DEAD", async () => {
    let calls = 0;
    const failing = withHandler(async () => {
      calls++;
      throw new Error("upstream unavailable");
    });
    const id = (await enqueue("notify-matching-members", { opportunityId: "o", actorId: "a" }, { maxAttempts: 3 }))!;

    const first = await runJobs({ workerId: "w", handlers: failing });
    expect(first).toMatchObject({ claimed: 1, failed: 1, dead: 0 });
    let job = await db.job.findUniqueOrThrow({ where: { id } });
    expect(job).toMatchObject({ status: "FAILED", attempts: 1, lockedBy: null, lastError: "Error: upstream unavailable" });
    const delay = job.runAt.getTime() - Date.now();
    expect(delay).toBeGreaterThan(4_000); // 10 s step with jitter: between 5 s and 10 s
    expect(delay).toBeLessThanOrEqual(10_000);

    // Not due yet: nothing is claimed.
    expect((await runJobs({ workerId: "w", handlers: failing })).claimed).toBe(0);

    for (const attempt of [2, 3]) {
      await db.job.update({ where: { id }, data: { runAt: new Date(Date.now() - 1000) } });
      await runJobs({ workerId: "w", handlers: failing });
      job = await db.job.findUniqueOrThrow({ where: { id } });
      expect(job.attempts).toBe(attempt);
    }
    expect(job.status).toBe("DEAD");
    expect(calls).toBe(3);
    expect((await listDeadJobs()).map((j) => j.id)).toEqual([id]);
    expect((await jobCountsByStatus()).DEAD).toBe(1);

    // Backoff doubles per attempt and is capped at one hour.
    expect(backoffMs(1, () => 1)).toBe(10_000);
    expect(backoffMs(2, () => 1)).toBe(20_000);
    expect(backoffMs(3, () => 0)).toBe(20_000);
    expect(backoffMs(30, () => 1)).toBe(3_600_000);
  });

  it("marks jobs of an unknown type DEAD at once", async () => {
    await db.job.create({ data: { type: "no-such-job", payload: {} } });
    expect(await runJobs({ workerId: "w" })).toMatchObject({ claimed: 1, dead: 1 });
  });

  it("never runs the same job in two concurrent workers (SKIP LOCKED)", async () => {
    for (let i = 0; i < 20; i++) await testJob(`o${i}`);
    const seen: string[] = [];
    const slow = withHandler(async (p) => {
      seen.push(p.opportunityId);
      await sleep(20);
    });
    const [a, b] = await Promise.all([runJobs({ limit: 15, workerId: "a", handlers: slow }), runJobs({ limit: 15, workerId: "b", handlers: slow })]);
    expect(a.claimed + b.claimed).toBe(20);
    expect(a.claimed).toBeGreaterThan(0);
    expect(b.claimed).toBeGreaterThan(0);
    expect(seen).toHaveLength(20);
    expect(new Set(seen).size).toBe(20);
    expect((await jobCountsByStatus()).DONE).toBe(20);
  });

  it("ignores a second job with the same dedupeKey, even inside a transaction", async () => {
    const first = await enqueue("notify-matching-members", { opportunityId: "o", actorId: "a" }, { dedupeKey: "k1" });
    expect(first).toBeTruthy();
    const second = await db.$transaction(async (tx) => {
      const id = await enqueue("notify-matching-members", { opportunityId: "o", actorId: "a" }, { dedupeKey: "k1", tx });
      await tx.job.count(); // the transaction is still usable after the conflict
      return id;
    });
    expect(second).toBeNull();
    expect(await db.job.count()).toBe(1);
  });

  it("reclaims jobs stuck RUNNING past the lock timeout", async () => {
    const stale = new Date(Date.now() - 10 * 60_000);
    const stuck = await db.job.create({ data: { type: "notify-matching-members", payload: { opportunityId: "o", actorId: "a" }, status: "RUNNING", attempts: 1, lockedAt: stale, lockedBy: "crashed" } });
    const exhausted = await db.job.create({ data: { type: "notify-matching-members", payload: { opportunityId: "o", actorId: "a" }, status: "RUNNING", attempts: 5, maxAttempts: 5, lockedAt: stale, lockedBy: "crashed" } });
    const fresh = await db.job.create({ data: { type: "notify-matching-members", payload: { opportunityId: "o", actorId: "a" }, status: "RUNNING", attempts: 1, lockedAt: new Date(), lockedBy: "alive" } });

    expect(await reclaimStuckJobs()).toEqual({ reclaimed: 2 });
    expect(await db.job.findUniqueOrThrow({ where: { id: stuck.id } })).toMatchObject({ status: "FAILED", lockedBy: null });
    expect((await db.job.findUniqueOrThrow({ where: { id: exhausted.id } })).status).toBe("DEAD");
    expect(await db.job.findUniqueOrThrow({ where: { id: fresh.id } })).toMatchObject({ status: "RUNNING", lockedBy: "alive" });

    // The reclaimed job runs again; the old worker can no longer complete it.
    const ran: string[] = [];
    await runJobs({ workerId: "new", handlers: withHandler(async (p) => void ran.push(p.opportunityId)) });
    expect(ran).toEqual(["o"]);
    expect((await db.job.findUniqueOrThrow({ where: { id: stuck.id } })).status).toBe("DONE");
  });

  it("refreshes the lock as each job of a batch starts, and skips a job whose lock was reclaimed", async () => {
    const [a, b, c] = [(await testJob("a"))!, (await testJob("b"))!, (await testJob("c"))!];
    for (const [i, id] of [a, b, c].entries()) await db.job.update({ where: { id }, data: { runAt: new Date(Date.now() - (3 - i) * 1000) } });
    const lockSeen: Record<string, number> = {};
    let firstEndedAt = 0;
    const ran: string[] = [];
    const slow = withHandler(async (p) => {
      const row = await db.job.findFirstOrThrow({ where: { payload: { path: ["opportunityId"], equals: p.opportunityId } } });
      lockSeen[p.opportunityId] = row.lockedAt!.getTime();
      ran.push(p.opportunityId);
      if (p.opportunityId === "a") {
        await sleep(150);
        // Meanwhile, job c's lock is reclaimed (as if it had timed out) and taken by another worker.
        await db.job.update({ where: { id: c }, data: { lockedBy: "other-worker" } });
        firstEndedAt = Date.now();
      }
    });
    const r = await runJobs({ limit: 3, workerId: "w", handlers: slow });
    expect(ran).toEqual(["a", "b"]);
    expect(lockSeen.b).toBeGreaterThanOrEqual(firstEndedAt - 5); // b's lock was taken when b started, not at claim time
    expect(r).toMatchObject({ claimed: 3, done: 2 });
    expect((await db.job.findUniqueOrThrow({ where: { id: c } })).lockedBy).toBe("other-worker"); // left alone
    expect((await db.job.findUniqueOrThrow({ where: { id: a } })).status).toBe("DONE");
    expect((await db.job.findUniqueOrThrow({ where: { id: b } })).status).toBe("DONE");
  });

  it("purges old DONE jobs and shows counts to staff only", async () => {
    await db.job.create({ data: { type: "t", payload: {}, status: "DONE", updatedAt: new Date(Date.now() - 8 * 86_400_000) } });
    await db.job.create({ data: { type: "t", payload: {}, status: "DONE" } });
    expect(await purgeDoneJobs()).toEqual({ purged: 1 });
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const member = await createUser();
    expect((await backgroundJobsOverview(mod)).counts).toMatchObject({ DONE: 1, DEAD: 0 });
    await expect(backgroundJobsOverview(member)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Staff without a recent second factor are sent to step up (SEC-09).
    await expect(backgroundJobsOverview({ ...mod, twoFactorVerifiedAt: null })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
  });
});
