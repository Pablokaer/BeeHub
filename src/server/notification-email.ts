import "server-only";
import { db } from "./db";
import { flushInlineJobs } from "./jobs/queue";
import { queueEmail } from "./mail/outbox";
import { logger } from "./logger";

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
 */
export async function queueNotificationDigests(limitUsers = 200) {
  const result = await db.$transaction(
    async (tx) => {
      const pending = await tx.$queryRaw<{ id: string; userId: string }[]>`
        SELECT id, "userId" FROM "Notification"
        WHERE "emailStatus" = 'QUEUED' AND "emailOutboxId" IS NULL
        ORDER BY "createdAt"
        LIMIT 5000
        FOR UPDATE SKIP LOCKED`;
      const byUser = new Map<string, string[]>();
      for (const n of pending) {
        if (!byUser.has(n.userId) && byUser.size >= limitUsers) continue;
        (byUser.get(n.userId) ?? byUser.set(n.userId, []).get(n.userId)!).push(n.id);
      }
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
      return { users: queued, notifications };
    },
    { timeout: 60_000 },
  );
  logger.info("notifications.email_digest_queued", result);
  await flushInlineJobs();
  return result;
}
