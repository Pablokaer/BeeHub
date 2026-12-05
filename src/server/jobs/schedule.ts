import "server-only";
import { purgeExpiredAuth } from "../auth/purge";
import { COUNTER_RECENT_WINDOW_MS, reconcilePostCounters } from "../counters";
import { eraseDueAccounts } from "../auth/service";
import { queueNotificationDigests } from "../notification-email";
import { clearAuditLogIps, purgeAuditLog, purgeEmailOutbox, purgeExpiredInvitations, purgeHandledSupportRequests, purgeReadNotifications, purgeReportEvidence, purgeResolvedReports } from "../retention";
import { purgeStaleRateLimits } from "../security/rate-limit";
import { purgeOrphanMedia } from "../storage/orphans";
import { reconcileTagUsage } from "../tags";
import { purgeDeadScheduledJobs, purgeDoneJobs } from "./runner";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type ScheduledTask = {
  /** Stable identifier: part of the job's dedupe key and of its advisory lock. Never rename a live task. */
  name: string;
  /** Interval. Slots are aligned to the Unix epoch (UTC), so an hourly task is due at every full hour, a daily one at 00:00 UTC. */
  everyMs: number;
  /** One line for the moderation panel. */
  description: string;
  /**
   * The work. Must be idempotent (a failed run is retried, a later slot repeats it, and a crash
   * mid-run leaves partial work) and should work in bounded chunks rather than one huge statement.
   * Its result is logged.
   */
  run: () => Promise<unknown>;
};

/**
 * Every recurring task. The scheduler (src/server/jobs/scheduler.ts) enqueues one `scheduled-task`
 * job per task and slot, so adding a task is one entry here plus the function it runs.
 */
export const SCHEDULE: readonly ScheduledTask[] = [
  { name: "notification-digest", everyMs: HOUR, description: "Queue notification email digests", run: () => queueNotificationDigests() },
  { name: "purge-rate-limits", everyMs: HOUR, description: "Delete expired rate-limit counters", run: () => purgeStaleRateLimits() },
  { name: "purge-jobs", everyMs: HOUR, description: "Delete DONE jobs older than 7 days and dead scheduled-task jobs older than 30", run: async () => ({ done: (await purgeDoneJobs()).purged, deadScheduled: (await purgeDeadScheduledJobs()).purged }) },
  { name: "reconcile-post-counters", everyMs: HOUR, description: "Recount likes, comments and shares of posts touched in the last 2 hours", run: () => reconcilePostCounters({ since: new Date(Date.now() - COUNTER_RECENT_WINDOW_MS) }) },
  { name: "reconcile-all-post-counters", everyMs: DAY, description: "Recount likes, comments and shares of every post", run: () => reconcilePostCounters() },
  { name: "purge-expired-auth", everyMs: DAY, description: "Delete expired sessions and spent sign-in tokens", run: () => purgeExpiredAuth() },
  { name: "erase-deleted-accounts", everyMs: HOUR, description: "Erase accounts whose deletion grace period has ended", run: () => eraseDueAccounts() },
  { name: "purge-email-outbox", everyMs: DAY, description: "Delete finished outbox emails queued more than 30 days ago", run: () => purgeEmailOutbox() },
  { name: "purge-read-notifications", everyMs: DAY, description: "Delete notifications read more than 180 days ago", run: () => purgeReadNotifications() },
  { name: "purge-audit-log", everyMs: DAY, description: "Delete audit log entries past AUDIT_LOG_RETENTION_DAYS", run: () => purgeAuditLog() },
  { name: "purge-resolved-reports", everyMs: DAY, description: "Delete reports resolved more than 365 days ago", run: () => purgeResolvedReports() },
  { name: "purge-handled-support-requests", everyMs: DAY, description: "Delete contact form requests handled more than 365 days ago", run: () => purgeHandledSupportRequests() },
  { name: "purge-expired-invitations", everyMs: DAY, description: "Delete pending invitations that expired more than 30 days ago", run: () => purgeExpiredInvitations() },
  { name: "purge-report-evidence", everyMs: DAY, description: "Clear report evidence 180 days after the report is resolved", run: () => purgeReportEvidence() },
  { name: "clear-audit-log-ips", everyMs: DAY, description: "Clear the IP address of audit log entries older than 183 days", run: () => clearAuditLogIps() },
  { name: "purge-orphan-media", everyMs: HOUR, description: "Delete uploads nothing has referenced for 24 hours, and their files", run: () => purgeOrphanMedia() },
  { name: "reconcile-tag-usage", everyMs: DAY, description: "Recount the usage of every tag and fix the counts that drifted", run: () => reconcileTagUsage() },
];
