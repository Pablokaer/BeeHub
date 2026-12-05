import "server-only";
import { db } from "./db";

/**
 * Post counters are denormalized: `likeCount` is the post's reactions, `commentCount` its PUBLISHED
 * comments (replies included) and `shareCount` its PUBLISHED reposts. Services adjust them in the
 * transaction that changes the counted rows (account deletion included); `reconcilePostCounters`
 * repairs any drift.
 */

/** Posts locked and recounted per reconciliation transaction. */
export const COUNTER_CHUNK_SIZE = 500;
/** The hourly run rechecks posts touched this recently: the last slot plus a margin for a late or slow run. */
export const COUNTER_RECENT_WINDOW_MS = 2 * 60 * 60_000;

/**
 * Locks the posts it can (`FOR NO KEY UPDATE SKIP LOCKED`: never blocks inserts that reference a post,
 * never waits on, or deadlocks with, a transaction that holds one), then recounts only those in a later
 * statement, so the counts see every change that committed before the lock. Services change the counted
 * rows first and the counter second, so a change still in flight applies its increment after our write.
 * A skipped post is rechecked on the next run. Writes only the counters that differ; `updatedAt` is left alone.
 */
async function reconcileChunk(ids: string[]) {
  return db.$transaction(async (tx) => {
    const locked = (await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Post" WHERE id = ANY(${ids}::text[]) ORDER BY id FOR NO KEY UPDATE SKIP LOCKED`).map((r) => r.id);
    if (locked.length === 0) return { locked: 0, fixed: 0 };
    const fixed = await tx.$executeRaw`
      UPDATE "Post" p SET "likeCount" = c.likes, "commentCount" = c.comments, "shareCount" = c.shares
      FROM (
        SELECT q.id,
          (SELECT count(*)::int FROM "Reaction" r WHERE r."postId" = q.id) AS likes,
          (SELECT count(*)::int FROM "Comment" cm WHERE cm."postId" = q.id AND cm.status = 'PUBLISHED') AS comments,
          (SELECT count(*)::int FROM "Post" s WHERE s."repostOfId" = q.id AND s.status = 'PUBLISHED') AS shares
        FROM "Post" q WHERE q.id = ANY(${locked}::text[])
      ) c
      WHERE p.id = c.id AND (p."likeCount", p."commentCount", p."shareCount") IS DISTINCT FROM (c.likes, c.comments, c.shares)`;
    return { locked: locked.length, fixed };
  });
}

/**
 * Recounts the like, comment and share counters of non-deleted posts, in chunks, and fixes those
 * that drifted. With `since`, only posts whose `updatedAt` is at least that recent (every counter
 * change through the services bumps it); without, every post. Idempotent. `skipped` posts were locked
 * by another transaction and are left to the next run.
 */
export async function reconcilePostCounters(opts: { since?: Date; chunkSize?: number } = {}) {
  const take = opts.chunkSize ?? COUNTER_CHUNK_SIZE;
  let checked = 0;
  let fixed = 0;
  let skipped = 0;
  let after: string | undefined;
  for (;;) {
    const page = await db.post.findMany({
      where: {
        status: { not: "DELETED" },
        ...(opts.since ? { updatedAt: { gte: opts.since } } : {}),
        ...(after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: "asc" },
      take,
      select: { id: true },
    });
    if (page.length === 0) break;
    const ids = page.map((p) => p.id);
    const r = await reconcileChunk(ids);
    checked += r.locked;
    fixed += r.fixed;
    skipped += ids.length - r.locked;
    if (page.length < take) break;
    after = ids[ids.length - 1];
  }
  return { checked, fixed, skipped };
}
