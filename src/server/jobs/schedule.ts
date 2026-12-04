import "server-only";
import { purgeExpiredAuth } from "../auth/purge";
import { eraseDueAccounts } from "../auth/service";
import { enforceRetention } from "../data-retention";
import { queueNotificationDigests } from "../notification-email";
import { purgeStaleRateLimits } from "../security/rate-limit";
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
  { name: "purge-expired-auth", everyMs: DAY, description: "Delete expired sessions and spent sign-in tokens", run: () => purgeExpiredAuth() },
  { name: "erase-deleted-accounts", everyMs: HOUR, description: "Erase accounts whose deletion grace period has ended", run: () => eraseDueAccounts() },
  { name: "enforce-retention", everyMs: DAY, description: "Delete emails, notifications, resolved reports and audit entries past their retention period", run: () => enforceRetention() },
];
