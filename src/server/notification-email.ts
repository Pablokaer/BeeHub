import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "./db";
import { flushInlineJobs } from "./jobs/queue";
import { queueEmail } from "./mail/outbox";
import { logger } from "./logger";
import { at } from "@/lib/invariant";

export type DigestOptions = {
  /** Notifications read per batch; each batch is one short transaction. */
  batchSize?: number;
  /** Batches per run; what is left waits for the next run. */
  maxBatches?: number;
};

type Cursor = { createdAt: Date; id: string };

/** Most extra notifications a batch claims per member beyond those in the batch itself. */
const REST_PER_USER = 5000;

/**
 * Queues one summary email per user for the notifications they opted to receive by email (status
 * QUEUED). Runs hourly as the `notification-digest` scheduled task (src/server/jobs/schedule.ts); also
 * `npm run notifications:email` or POST /api/cron/notification-emails. The `send-email` jobs then
 * deliver the digests (worker or /api/cron/run-jobs).
 *
 * Each digest claims its notifications by setting `emailOutboxId`, in the same transaction that
 * writes the email and its job. Rows are selected with FOR UPDATE SKIP LOCKED and only while
 * unclaimed, so concurrent runs claim disjoint sets and a notification is never in two digests.
 * There is no claim to expire: the claim exists exactly when the job does, and the queue already
 * recovers jobs from crashed workers. The job moves the notifications to the email's final status:
 * SENT only once the SMTP server accepted it (LOGGED without a transport), FAILED if every attempt
 * failed, SUPPRESSED or CANCELLED when it was not sent.
 *
 * The run walks the unclaimed QUEUED notifications in batches, oldest first, with a keyset cursor on
 * (createdAt, id) over the partial index "Notification_email_queued_idx". A batch also claims the
 * other unclaimed notifications of the users it found, so a run sends each user one digest even when
 * their notifications span several batches.
 */
export async function queueNotificationDigests({ batchSize = 500, maxBatches = 100 }: DigestOptions = {}) {
  const total = { users: 0, notifications: 0, batches: 0 };
  let cursor: Cursor | null = null;
  while (total.batches < maxBatches) {
    const batch = await queueDigestBatch(cursor, batchSize);
    if (!batch) break;
    total.batches++;
    total.users += batch.users;
    total.notifications += batch.notifications;
    cursor = batch.cursor;
  }
  const result = { users: total.users, notifications: total.notifications };
  logger.info("notifications.email_digest_queued", { ...result, batches: total.batches });
  await flushInlineJobs();
  return result;
}

/** One batch in its own transaction; null when no unclaimed QUEUED notification is left after `cursor`. */
async function queueDigestBatch(cursor: Cursor | null, batchSize: number) {
  return db.$transaction(
    async (tx) => {
      const after = cursor ? Prisma.sql`AND ("createdAt", id) > (${cursor.createdAt}, ${cursor.id})` : Prisma.empty;
      const head = await tx.$queryRaw<{ id: string; userId: string; createdAt: Date }[]>`
        SELECT id, "userId", "createdAt" FROM "Notification"
        WHERE "emailStatus" = 'QUEUED' AND "emailOutboxId" IS NULL ${after}
        ORDER BY "createdAt", id
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED`;
      if (head.length === 0) return null;
      const last = at(head, head.length - 1);

      const byUser = new Map<string, string[]>();
      for (const n of head) {
        const ids = byUser.get(n.userId) ?? [];
        byUser.set(n.userId, ids);
        ids.push(n.id);
      }
      // The rest of these users' unclaimed notifications, before or after this batch, join the same
      // digest: the oldest REST_PER_USER per user, so one huge backlog cannot build a giant claim.
      // Edge case: rows skipped here (over the cap, or locked by another transaction that then leaves
      // them unclaimed) and later than the cursor are read by a later batch of this run, so that member
      // gets a second digest in the same run. Each notification is still sent once.
      const headIds = head.map((n) => n.id);
      const rest = await tx.$queryRaw<{ id: string; userId: string }[]>`
        SELECT n.id, n."userId" FROM unnest(${[...byUser.keys()]}::text[]) AS u(id)
        CROSS JOIN LATERAL (
          SELECT id, "userId" FROM "Notification"
          WHERE "userId" = u.id AND "emailStatus" = 'QUEUED' AND "emailOutboxId" IS NULL
            AND NOT (id = ANY(${headIds}))
          ORDER BY "createdAt", id
          LIMIT ${REST_PER_USER}
          FOR UPDATE SKIP LOCKED
        ) n`;
      for (const n of rest) byUser.get(n.userId)?.push(n.id);

      const users = await tx.user.findMany({
        where: { id: { in: [...byUser.keys()] } },
        select: { id: true, email: true, status: true, emailVerifiedAt: true },
      });
      const byId = new Map(users.map((u) => [u.id, u]));
      let queued = 0;
      let notifications = 0;
      for (const [userId, ids] of byUser) {
        const user = byId.get(userId);
        if (!user || user.status !== "ACTIVE" || !user.emailVerifiedAt) {
          await tx.notification.updateMany({ where: { id: { in: ids } }, data: { emailStatus: null } });
          continue;
        }
        const outboxId = await queueEmail(tx, { kind: "notification-digest", to: user.email, userId });
        await tx.notification.updateMany({ where: { id: { in: ids } }, data: { emailOutboxId: outboxId } });
        queued++;
        notifications += ids.length;
      }
      return { users: queued, notifications, cursor: { createdAt: last.createdAt, id: last.id } };
    },
    { timeout: 60_000 },
  );
}
