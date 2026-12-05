import "server-only";
import type { NotificationType } from "@/generated/prisma/enums";
import { db, type Tx } from "../db";
import { enqueue } from "../jobs/queue";
import { logger } from "../logger";
import { UnauthenticatedError } from "../errors";
import { sha256 } from "../security/crypto";
import { RATE_RULES } from "../security/rate-limit";
import { getStorage, InvalidStorageKeyError } from "../storage";

/**
 * Parts of the right to erasure (`eraseAccount`, run when the deletion grace period ends) that go beyond deleting the member's own rows:
 * keeping what belongs to organizations and projects, keeping other members' counters and replies
 * consistent, and purging the traces the user row does not cascade to (the tombstone is kept).
 * Every function runs inside the deletion transaction.
 */

/** Storage keys per `erase-media` job, so a payload stays small. */
export const ERASE_MEDIA_BATCH = 100;
/** File deletions retry for about 10 hours (backoff grows to 1 h between attempts) before the job is DEAD, to ride out a storage outage. */
export const ERASE_MEDIA_MAX_ATTEMPTS = 20;

/**
 * Notifications about something the member did themselves, whose text names them (or quotes what they
 * wrote). Notifications voiced by an organization or project (updates, matches, invitations,
 * partnerships, application decisions) stay with their recipients.
 */
const PERSONAL_NOTIFICATIONS: NotificationType[] = [
  "CONNECTION_REQUEST", "CONNECTION_ACCEPTED", "FOLLOW_REQUEST", "NEW_FOLLOWER", "POST_COMMENT", "COMMENT_REPLY",
  "POST_LIKE", "POST_SHARE", "MENTION", "NEW_MESSAGE", "APPLICATION_RECEIVED", "INVITATION_ACCEPTED",
];

/**
 * Makes concurrent writes by the member wait for (or see) the deletion: the deletion transaction
 * holds the user row FOR UPDATE, and writers that would leave something behind (uploads, likes)
 * take it FOR SHARE in their own transaction and stop if the account is gone.
 */
export async function assertNotDeletedUnderLock(tx: Tx, userId: string) {
  const [row] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM "User" WHERE id = ${userId} FOR SHARE`;
  if (!row || row.status === "DELETED") throw new UnauthenticatedError();
}

/**
 * Removes the member's engagement from posts that survive the deletion, keeping their counters
 * right (as unliking, deleting a comment or deleting a share would): likes, published comments and
 * shares of other posts. Other members' replies to the member's comments are kept, moved up to the
 * top level. Call it before the member's posts, comments and reactions are deleted.
 */
export async function releaseEngagement(tx: Tx, userId: string) {
  // Shares: the member's personal reposts are about to be deleted (shares made as an organization or
  // project stay with it, on the tombstone, and keep counting).
  await tx.$executeRaw`
    UPDATE "Post" o SET "shareCount" = GREATEST(0, o."shareCount" - s.n)
    FROM (SELECT "repostOfId" AS id, COUNT(*)::int AS n FROM "Post"
          WHERE "authorId" = ${userId} AND "repostOfId" IS NOT NULL AND status = 'PUBLISHED'
            AND "organizationId" IS NULL AND "projectId" IS NULL
          GROUP BY "repostOfId") s
    WHERE o.id = s.id`;
  await tx.$executeRaw`
    UPDATE "Post" p SET "likeCount" = GREATEST(0, p."likeCount" - 1)
    FROM "Reaction" r WHERE r."postId" = p.id AND r."userId" = ${userId}`;
  await tx.$executeRaw`
    UPDATE "Post" p SET "commentCount" = GREATEST(0, p."commentCount" - c.n)
    FROM (SELECT "postId" AS id, COUNT(*)::int AS n FROM "Comment"
          WHERE "authorId" = ${userId} AND status = 'PUBLISHED' GROUP BY "postId") c
    WHERE p.id = c.id`;
  // Replies cascade with their parent: keep other members' replies as top-level comments.
  await tx.$executeRaw`
    UPDATE "Comment" SET "parentId" = NULL
    WHERE "authorId" <> ${userId} AND "parentId" IN (SELECT id FROM "Comment" WHERE "authorId" = ${userId})`;
}

/**
 * Purges the traces of the member that do not cascade from their rows: mentions of them, the
 * notifications they caused that name them and the pending jobs that would create more,
 * their emails, the IPs and email hash in audit entries about them, what they wrote in reports
 * (and reports about them), the evidence copied from their content onto reports, and rate-limit counters keyed on their address or id.
 */
export async function eraseTraces(tx: Tx, user: { id: string; email: string }) {
  const userId = user.id;
  const email = user.email.toLowerCase();
  // The handle is released, so a new owner of the username must not inherit these.
  await tx.mention.deleteMany({ where: { userId } });
  await tx.notification.deleteMany({ where: { actorId: userId, type: { in: PERSONAL_NOTIFICATIONS } } });
  await tx.$executeRaw`DELETE FROM "Job" WHERE type = 'notify-mentions' AND payload->>'actorId' = ${userId} AND status <> 'RUNNING'`;

  // Emails: the rows hold the address (and outside production the body). Their send jobs become no-ops.
  const outbox = await tx.emailOutbox.findMany({
    where: { OR: [{ userId }, { to: { equals: email, mode: "insensitive" } }] },
    select: { id: true },
  });
  const outboxIds = outbox.map((o) => o.id);
  await tx.job.deleteMany({ where: { dedupeKey: { in: outboxIds.map((id) => `send-email:${id}`) }, status: { not: "RUNNING" } } });
  await tx.emailOutbox.deleteMany({ where: { id: { in: outboxIds } } });

  // Audit entries stay (they are the security record) but lose what identifies the person.
  await tx.$executeRaw`
    UPDATE "AuditLog" SET ip = NULL, metadata = metadata - 'emailHash'
    WHERE "actorId" = ${userId}
       OR ("entityType" IN ('User', 'USER') AND "entityId" = ${userId})
       OR metadata->>'emailHash' = ${sha256(email)}`;

  // Reports stay for moderation history, without the free text.
  await tx.report.updateMany({
    where: { OR: [{ reporterId: userId }, { targetType: "USER", targetId: userId }] },
    data: { details: null },
  });
  // Appeals are the member's own words about a decision; the decision itself stays in the audit log.
  await tx.appeal.deleteMany({ where: { userId } });
  await tx.user.updateMany({ where: { id: userId }, data: { suspensionReason: null } });
  // Moderation evidence (MOD-02) copied from their content, or about their account, is cleared too.
  // Keeping it after erasure on legitimate-interest grounds awaits legal sign-off.
  await tx.$executeRaw`
    UPDATE "Report" SET evidence = NULL
    WHERE evidence IS NOT NULL AND (evidence->>'authorId' = ${userId} OR ("targetType" = 'USER' AND "targetId" = ${userId}))`;
  // A private message they received keeps its evidence (it is the sender's content) but no longer names them.
  await tx.$executeRaw`
    UPDATE "Report" SET evidence = evidence - 'recipientId' - 'recipientUsername'
    WHERE evidence IS NOT NULL AND evidence->>'recipientId' = ${userId}`;

  // Exact keys only: a substring match would also reset the counters of other accounts
  // (deleting b@x.test must not touch ab@x.test).
  const { exact, prefixes } = rateLimitKeys(userId, email);
  await tx.rateLimit.deleteMany({ where: { key: { in: exact } } });
  for (const prefix of prefixes) {
    await tx.$executeRaw`DELETE FROM "RateLimit" WHERE key LIKE ${likePrefix(prefix)} ESCAPE '\\'`;
  }
}

/** A LIKE pattern matching strings that start with `prefix` literally (`%`, `_` and `\` escaped). */
function likePrefix(prefix: string) {
  return `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * The rate-limit keys (`<rule>:<subject>`, src/server/security/rate-limit.ts) that name this account:
 * every rule keyed on the user id, the per-address login backoff, and the `<address>|<ip>` subjects
 * of sign-in and password-reset limits (prefixes end at the `|`, so no other address matches).
 */
export function rateLimitKeys(userId: string, email: string) {
  const exact = [
    ...Object.keys(RATE_RULES).map((rule) => `${rule}:${userId}`),
    `login:sensitive-account|${userId}`,
    `login:change-password|${userId}`,
    `loginAccount:${email}`,
  ];
  return { exact, prefixes: [`login:${email}|`, `passwordReset:${email}|`] };
}

/**
 * Deletes the member's uploads. Files still shown by an organization or project (logos, covers,
 * gallery images, images of organization and project posts) stay and lose their owner; everything else
 * the member uploaded, and every private original (`sourceKey`), is erased: its `MediaAsset` row
 * now, and the file through the storage in `erase-media` jobs written in this transaction, so a
 * storage outage is retried instead of failing (or half-finishing) the deletion.
 * Call it after the member's profile and posts are gone.
 */
export async function eraseMedia(tx: Tx, userId: string) {
  const assets = await tx.mediaAsset.findMany({ where: { ownerId: userId }, select: { id: true, key: true, sourceKey: true } });
  if (assets.length === 0) return;
  const keys = assets.map((a) => a.key);
  const [orgs, projects, projectImages, postImages] = await Promise.all([
    tx.organization.findMany({ where: { OR: [{ logoKey: { in: keys } }, { coverKey: { in: keys } }] }, select: { logoKey: true, coverKey: true } }),
    tx.project.findMany({ where: { OR: [{ logoKey: { in: keys } }, { coverKey: { in: keys } }] }, select: { logoKey: true, coverKey: true } }),
    tx.projectImage.findMany({ where: { key: { in: keys } }, select: { key: true } }),
    tx.postImage.findMany({ where: { key: { in: keys } }, select: { key: true } }),
  ]);
  const inUse = new Set<string>([
    ...orgs.flatMap((o) => [o.logoKey, o.coverKey]),
    ...projects.flatMap((p) => [p.logoKey, p.coverKey]),
    ...projectImages.map((i) => i.key),
    ...postImages.map((i) => i.key),
  ].filter((k): k is string => !!k));

  const kept = assets.filter((a) => inUse.has(a.key));
  const erased = assets.filter((a) => !inUse.has(a.key));
  const files = [...erased.map((a) => a.key), ...assets.map((a) => a.sourceKey).filter((k): k is string => !!k)];

  if (kept.length) await tx.mediaAsset.updateMany({ where: { id: { in: kept.map((a) => a.id) } }, data: { ownerId: null, sourceKey: null } });
  if (erased.length) await tx.mediaAsset.deleteMany({ where: { id: { in: erased.map((a) => a.id) } } });
  for (let i = 0; i < files.length; i += ERASE_MEDIA_BATCH) {
    await enqueue("erase-media", { keys: files.slice(i, i + ERASE_MEDIA_BATCH) }, { tx, maxAttempts: ERASE_MEDIA_MAX_ATTEMPTS });
  }
}

/**
 * The `erase-media` job handler: deletes the files from the storage. Idempotent (deleting a missing
 * object is not an error); any storage failure throws, so the whole batch is retried with backoff.
 * A key that is still (or again) referenced by a `MediaAsset` row is left alone.
 */
export async function eraseStoredMedia(keys: string[]) {
  const live = await db.mediaAsset.findMany({ where: { OR: [{ key: { in: keys } }, { sourceKey: { in: keys } }] }, select: { key: true, sourceKey: true } });
  const keep = new Set(live.flatMap((a) => [a.key, a.sourceKey]));
  const storage = getStorage();
  for (const key of keys) {
    if (keep.has(key)) continue;
    try {
      await storage.delete(key);
    } catch (err) {
      // Such a key was never written by the storage, so there is nothing to delete; retrying cannot help.
      if (err instanceof InvalidStorageKeyError) {
        logger.warn("media.erase_invalid_key", { err });
        continue;
      }
      throw err;
    }
  }
}
