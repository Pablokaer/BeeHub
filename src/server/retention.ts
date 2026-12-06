import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "./db";
import { AUDIT_LOG_MIN_RETENTION_DAYS, env } from "./env";
import { logger } from "./logger";

/**
 * Data retention (DATA-01). Rows that are no longer needed are deleted by the daily `purge-*`
 * scheduled tasks (src/server/jobs/schedule.ts). Every purge is idempotent and deletes in batches of
 * `PURGE_BATCH_SIZE`, each its own short statement, so a large backlog never holds one long lock and
 * a crash mid-run only leaves work for the next run. Retention periods are documented in the README
 * ("Data retention").
 */

/** Finished outbox emails (sent, logged, failed, suppressed or cancelled) are kept this long after they were queued. */
export const EMAIL_OUTBOX_RETENTION_DAYS = 30;
/** Read notifications are kept this long after they were read. Unread ones are kept. */
export const READ_NOTIFICATION_RETENTION_DAYS = 180;
/** Resolved reports (actioned or dismissed) are kept this long after resolution. Open reports are kept until resolved. */
export const RESOLVED_REPORT_RETENTION_DAYS = 365;
/** Contact form requests (src/server/support.ts) are kept this long after staff marked them handled. Open ones are kept. */
export const HANDLED_SUPPORT_REQUEST_RETENTION_DAYS = 365;
/**
 * The staff-only copy of reported content on a report (`Report.evidence`, MOD-02) is cleared this
 * long after the report is resolved; the report itself follows `RESOLVED_REPORT_RETENTION_DAYS`,
 * which must stay longer. Open reports keep their evidence. Pending legal sign-off.
 */
export const REPORT_EVIDENCE_RETENTION_DAYS = 180;
/**
 * IP addresses on audit log entries are cleared this long after the entry was written; the entry
 * itself follows `AUDIT_LOG_RETENTION_DAYS`. Access logs (IP, date and time) must be kept at least
 * 6 months (Marco Civil da Internet, art. 15), so this is the legal floor and no shorter.
 */
export const AUDIT_LOG_IP_RETENTION_DAYS = AUDIT_LOG_MIN_RETENTION_DAYS;
/**
 * Pending invitations past their expiry (SEC-19, `INVITATION_EXPIRY_DAYS`) are kept this long after they
 * expired, so the invitee and the team see them as expired for a while, then deleted.
 */
export const EXPIRED_INVITATION_RETENTION_DAYS = 30;
/** Rows deleted per statement. */
export const PURGE_BATCH_SIZE = 1000;

const DAY_MS = 86_400_000;

export type PurgeOptions = { now?: Date; days?: number; batchSize?: number };

/** Deletes `batchSize` ids at a time from `table` where `where` holds, until none is left. Returns the number deleted. */
async function deleteInBatches(table: string, where: Prisma.Sql, batchSize: number) {
  const t = Prisma.raw(`"${table}"`);
  let total = 0;
  for (;;) {
    const count = await db.$executeRaw`DELETE FROM ${t} WHERE id IN (SELECT id FROM ${t} WHERE ${where} LIMIT ${batchSize})`;
    total += count;
    if (count < batchSize) return total;
  }
}

function cutoff(now: Date, days: number) {
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * Deletes outbox emails queued more than `days` ago that are finished (any status but QUEUED). A
 * QUEUED row is deleted only when no live `send-email` job (PENDING, RUNNING or FAILED, i.e. due for
 * a retry) is left for it, so an email that may still be delivered is never removed. Such a row may be
 * a digest that never finished: in the same statement its still-QUEUED notifications are released
 * (`emailOutboxId` null), so the next digest run picks them up instead of leaving them claimed forever.
 */
export async function purgeEmailOutbox({ now = new Date(), days = EMAIL_OUTBOX_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: PurgeOptions = {}) {
  const before = cutoff(now, days);
  let deleted = 0;
  let released = 0;
  for (;;) {
    // One statement per batch, so the delete and the release are atomic.
    const [row] = await db.$queryRaw<{ deleted: number; released: number }[]>`
      WITH gone AS (
        DELETE FROM "EmailOutbox" WHERE id IN (
          SELECT o.id FROM "EmailOutbox" o
          WHERE o."createdAt" < ${before} AND (o.status <> 'QUEUED' OR NOT EXISTS (
            SELECT 1 FROM "Job" j WHERE j."dedupeKey" = 'send-email:' || o.id AND j.status IN ('PENDING', 'RUNNING', 'FAILED')))
          LIMIT ${batchSize})
        RETURNING id, status
      ), freed AS (
        UPDATE "Notification" SET "emailOutboxId" = NULL
        WHERE "emailStatus" = 'QUEUED' AND "emailOutboxId" IN (SELECT id FROM gone WHERE status = 'QUEUED')
        RETURNING 1
      )
      SELECT (SELECT count(*)::int FROM gone) AS deleted, (SELECT count(*)::int FROM freed) AS released`;
    if (!row) break;
    deleted += row.deleted;
    released += row.released;
    if (row.deleted < batchSize) break;
  }
  logger.info("retention.purged", { table: "EmailOutbox", days, deleted, releasedNotifications: released });
  return { deleted, releasedNotifications: released };
}

/**
 * Deletes notifications read more than `days` ago. Unread notifications are kept, and so are those
 * still waiting on their digest email (`emailStatus` QUEUED).
 */
export async function purgeReadNotifications({ now = new Date(), days = READ_NOTIFICATION_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: PurgeOptions = {}) {
  const deleted = await deleteInBatches(
    "Notification",
    Prisma.sql`"readAt" < ${cutoff(now, days)} AND "emailStatus" IS DISTINCT FROM 'QUEUED'`,
    batchSize,
  );
  logger.info("retention.purged", { table: "Notification", days, deleted });
  return { deleted };
}

/**
 * Deletes audit log entries older than `days` (the `AUDIT_LOG_RETENTION_DAYS` policy). 0 keeps the
 * audit log forever: nothing is deleted. The audit log holds the access logs, which must be kept at
 * least 6 months (Marco Civil da Internet, art. 15), so a shorter period is refused. `moderation.*`
 * entries about an account that is still suspended are kept for as long as the suspension lasts.
 * Moderation evidence (MOD-02) is kept on the report (`Report.evidence`, see purgeReportEvidence),
 * not in the audit log; set 0 to keep every entry forever.
 */
export async function purgeAuditLog({ now = new Date(), days = env().AUDIT_LOG_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: PurgeOptions = {}) {
  if (days <= 0) {
    logger.info("retention.purged", { table: "AuditLog", days, deleted: 0, kept: "forever" });
    return { deleted: 0 };
  }
  if (days < AUDIT_LOG_MIN_RETENTION_DAYS) throw new Error(`Audit log retention must be 0 or at least ${AUDIT_LOG_MIN_RETENTION_DAYS} days`);
  const deleted = await deleteInBatches(
    "AuditLog",
    Prisma.sql`"createdAt" < ${cutoff(now, days)}
      AND NOT (action LIKE 'moderation.%' AND EXISTS (SELECT 1 FROM "User" u WHERE u.id = "AuditLog"."entityId" AND u.status = 'SUSPENDED'))`,
    batchSize,
  );
  logger.info("retention.purged", { table: "AuditLog", days, deleted });
  return { deleted };
}

/** Deletes reports actioned or dismissed more than `days` ago. Open reports are kept. */
export async function purgeResolvedReports({ now = new Date(), days = RESOLVED_REPORT_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: PurgeOptions = {}) {
  const deleted = await deleteInBatches("Report", Prisma.sql`status <> 'OPEN' AND "resolvedAt" < ${cutoff(now, days)}`, batchSize);
  logger.info("retention.purged", { table: "Report", days, deleted });
  return { deleted };
}

/** Deletes contact form requests handled more than `days` ago. Open requests are kept. */
export async function purgeHandledSupportRequests({ now = new Date(), days = HANDLED_SUPPORT_REQUEST_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: PurgeOptions = {}) {
  const deleted = await deleteInBatches("SupportRequest", Prisma.sql`"handledAt" < ${cutoff(now, days)}`, batchSize);
  logger.info("retention.purged", { table: "SupportRequest", days, deleted });
  return { deleted };
}

/**
 * Clears the evidence (`Report.evidence`) of reports resolved more than `days` ago; the report, its
 * reason and decision stay until purgeResolvedReports deletes them. Open reports are never touched.
 * Evidence is never kept longer than its report, so `days` above RESOLVED_REPORT_RETENTION_DAYS is refused.
 */
export async function purgeReportEvidence({ now = new Date(), days = REPORT_EVIDENCE_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: PurgeOptions = {}) {
  if (days > RESOLVED_REPORT_RETENTION_DAYS) throw new Error(`Report evidence retention must be at most ${RESOLVED_REPORT_RETENTION_DAYS} days`);
  const before = cutoff(now, days);
  let cleared = 0;
  for (;;) {
    const count = await db.$executeRaw`
      UPDATE "Report" SET evidence = NULL
      WHERE id IN (SELECT id FROM "Report" WHERE evidence IS NOT NULL AND status <> 'OPEN' AND "resolvedAt" < ${before} LIMIT ${batchSize})`;
    cleared += count;
    if (count < batchSize) break;
  }
  logger.info("retention.purged", { table: "Report", column: "evidence", days, cleared });
  return { cleared };
}

/**
 * Clears the IP address of audit log entries written more than `days` ago (never fewer than the
 * 6-month legal floor). The entries themselves are kept (see purgeAuditLog). The append-only trigger
 * on AuditLog allows this redaction.
 */
export async function clearAuditLogIps({ now = new Date(), days = AUDIT_LOG_IP_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: PurgeOptions = {}) {
  if (days < AUDIT_LOG_MIN_RETENTION_DAYS) throw new Error(`Audit log IP retention must be at least ${AUDIT_LOG_MIN_RETENTION_DAYS} days`);
  const before = cutoff(now, days);
  let cleared = 0;
  for (;;) {
    const count = await db.$executeRaw`
      UPDATE "AuditLog" SET ip = NULL
      WHERE id IN (SELECT id FROM "AuditLog" WHERE ip IS NOT NULL AND "createdAt" < ${before} LIMIT ${batchSize})`;
    cleared += count;
    if (count < batchSize) break;
  }
  logger.info("retention.purged", { table: "AuditLog", column: "ip", days, cleared });
  return { cleared };
}

/**
 * Deletes PENDING invitations that expired more than `days` ago (SEC-19). Answered or cancelled
 * invitations are kept: they are the team's membership history.
 */
export async function purgeExpiredInvitations({ now = new Date(), days = EXPIRED_INVITATION_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: PurgeOptions = {}) {
  const deleted = await deleteInBatches("Invitation", Prisma.sql`status = 'PENDING' AND "expiresAt" < ${cutoff(now, days)}`, batchSize);
  logger.info("retention.purged", { table: "Invitation", days, deleted });
  return { deleted };
}
