import "server-only";
import { db } from "./db";

/**
 * Retention periods enforced by the `enforce-retention` scheduled task, in days. The full retention
 * table, including the categories other tasks or the account deletion flow handle, is
 * docs/privacy/retention.md: change both together.
 */
export const RETENTION_DAYS = {
  /** Finished emails (sent, logged, suppressed, cancelled or failed): address, subject and status. Queued ones are never purged. */
  emailOutbox: 30,
  /** In-app notifications, read or not. */
  notifications: 180,
  /** Resolved reports (actioned or dismissed). Open reports are kept until a moderator resolves them. */
  resolvedReports: 365,
  /** IP address on audit log entries; the entry itself is kept longer. */
  auditLogIp: 90,
  /** Audit log entries (security and moderation history), except moderation.* entries about accounts that are still suspended. */
  auditLog: 365,
} as const;

/** Rows handled per statement, so no run holds long locks or builds a huge transaction. */
const BATCH = 1000;
const DAY_MS = 86_400_000;

const before = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

/** Repeats `step` (one batch, returning the rows it handled) until a batch comes back short. */
async function inBatches(step: () => Promise<number>) {
  let total = 0;
  for (;;) {
    const n = await step();
    total += n;
    if (n < BATCH) return total;
  }
}

/** Deletes, in batches, the rows `ids` selects (the ids of one batch). */
function deleteBatches(ids: () => Promise<{ id: string }[]>, remove: (ids: string[]) => Promise<{ count: number }>) {
  return inBatches(async () => {
    const batch = (await ids()).map((r) => r.id);
    return batch.length ? (await remove(batch)).count : 0;
  });
}

/**
 * The `enforce-retention` task: deletes (or for audit IPs, clears) the data older than its period in
 * RETENTION_DAYS. Idempotent, and works in batches of 1000 rows.
 */
export async function enforceRetention(now = new Date()) {
  const outboxCutoff = before(now, RETENTION_DAYS.emailOutbox);
  const emailOutbox = await deleteBatches(
    () => db.emailOutbox.findMany({ where: { status: { not: "QUEUED" }, createdAt: { lt: outboxCutoff } }, select: { id: true }, take: BATCH }),
    (ids) => db.emailOutbox.deleteMany({ where: { id: { in: ids } } }),
  );

  const notificationCutoff = before(now, RETENTION_DAYS.notifications);
  const notifications = await deleteBatches(
    () => db.notification.findMany({ where: { createdAt: { lt: notificationCutoff } }, select: { id: true }, take: BATCH }),
    (ids) => db.notification.deleteMany({ where: { id: { in: ids } } }),
  );

  const reportCutoff = before(now, RETENTION_DAYS.resolvedReports);
  const reports = await deleteBatches(
    () => db.report.findMany({ where: { status: { not: "OPEN" }, resolvedAt: { lt: reportCutoff } }, select: { id: true }, take: BATCH }),
    (ids) => db.report.deleteMany({ where: { id: { in: ids } } }),
  );

  // The moderation history of a suspended account is kept for as long as the suspension lasts.
  const auditCutoff = before(now, RETENTION_DAYS.auditLog);
  const auditLogs = await deleteBatches(
    () => db.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM "AuditLog" a
      WHERE a."createdAt" < ${auditCutoff}
        AND NOT (a.action LIKE 'moderation.%' AND EXISTS (SELECT 1 FROM "User" u WHERE u.id = a."entityId" AND u.status = 'SUSPENDED'))
      LIMIT ${BATCH}`,
    (ids) => db.auditLog.deleteMany({ where: { id: { in: ids } } }),
  );

  const ipCutoff = before(now, RETENTION_DAYS.auditLogIp);
  const auditIps = await inBatches(async () => {
    const ids = (await db.auditLog.findMany({ where: { ip: { not: null }, createdAt: { lt: ipCutoff } }, select: { id: true }, take: BATCH })).map((r) => r.id);
    return ids.length ? (await db.auditLog.updateMany({ where: { id: { in: ids } }, data: { ip: null } })).count : 0;
  });

  return { emailOutbox, notifications, reports, auditLogs, auditIps };
}
