import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { addComment, createPost, toggleLike } from "@/server/posts";
import { reconcilePostCounters } from "@/server/counters";
import { SCHEDULE } from "@/server/jobs/schedule";
import { createUser, resetDb } from "../helpers";

const post = (body: string, extra: Record<string, unknown> = {}) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [], ...extra });
const counters = (id: string) => db.post.findUniqueOrThrow({ where: { id }, select: { likeCount: true, commentCount: true, shareCount: true } });
/** Makes the posts look untouched for a day, so a `since` reconciliation skips them. */
const age = (ids: string[]) => db.$executeRaw`UPDATE "Post" SET "updatedAt" = now() - interval '1 day' WHERE id = ANY(${ids}::text[])`;

describe("post counters", () => {
  beforeEach(resetDb);

  it("repairs drifted counters, and only checks recently touched posts when given `since`", async () => {
    const ana = await createUser();
    const bea = await createUser();
    const a = await createPost(ana, post("Touched"));
    const b = await createPost(ana, post("Quiet"));
    for (const id of [a.id, b.id]) {
      await toggleLike(bea, id);
      await addComment(bea, { postId: id, body: "Hi" });
    }
    await createPost(bea, post("", { repostOfId: a.id }));

    // Drift: wrong counters, and a comment hidden without adjusting the counter (as moderation does).
    await db.$executeRaw`UPDATE "Post" SET "likeCount" = 7, "commentCount" = 9, "shareCount" = 4 WHERE id IN (${a.id}, ${b.id})`;
    await db.comment.updateMany({ where: { postId: b.id }, data: { status: "REMOVED" } });
    await age([a.id, b.id]);
    // Unliking through the service bumps `updatedAt`, so only `a` counts as recently touched.
    await toggleLike(bea, a.id);

    const recent = await reconcilePostCounters({ since: new Date(Date.now() - 60 * 60_000) });
    expect(recent).toEqual({ checked: 2, fixed: 1, skipped: 0 }); // `a` and bea's repost; the repost's counters were right
    expect(await counters(a.id)).toEqual({ likeCount: 0, commentCount: 1, shareCount: 1 });
    expect(await counters(b.id)).toEqual({ likeCount: 7, commentCount: 9, shareCount: 4 });

    // The full sweep, in small chunks, reaches every post; a second run has nothing left to fix.
    expect(await reconcilePostCounters({ chunkSize: 2 })).toEqual({ checked: 3, fixed: 1, skipped: 0 });
    expect(await counters(b.id)).toEqual({ likeCount: 1, commentCount: 0, shareCount: 0 });
    expect(await reconcilePostCounters()).toEqual({ checked: 3, fixed: 0, skipped: 0 });
  });

  it("skips posts another transaction has locked, and fixes them on the next run", async () => {
    const ana = await createUser();
    const a = await createPost(ana, post("Busy"));
    await db.$executeRaw`UPDATE "Post" SET "likeCount" = 5 WHERE id = ${a.id}`;
    let locked!: () => void;
    let release!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const released = new Promise<void>((r) => (release = r));
    const holder = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Post" WHERE id = ${a.id} FOR UPDATE`;
      locked();
      await released;
    }, { timeout: 20_000 });
    await isLocked;
    expect(await reconcilePostCounters()).toEqual({ checked: 0, fixed: 0, skipped: 1 });
    release();
    await holder;
    expect(await reconcilePostCounters()).toEqual({ checked: 1, fixed: 1, skipped: 0 });
    expect((await counters(a.id)).likeCount).toBe(0);
  });

  it("is scheduled hourly for recent posts and daily for all of them", () => {
    const tasks = Object.fromEntries(SCHEDULE.map((t) => [t.name, t.everyMs]));
    expect(tasks["reconcile-post-counters"]).toBe(60 * 60_000);
    expect(tasks["reconcile-all-post-counters"]).toBe(24 * 60 * 60_000);
  });
});
