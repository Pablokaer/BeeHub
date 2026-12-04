/** Job queue timings, in a module of their own so the runner, registry and scheduler can share them without import cycles. */

/** A RUNNING job whose lock is older than this is assumed to belong to a crashed worker. */
export const LOCK_TIMEOUT_MS = 5 * 60_000;
/** DONE jobs are deleted after this many days. */
export const DONE_RETENTION_DAYS = 7;
/** DEAD `scheduled-task` jobs are deleted after this many days (a new one is created every slot). */
export const DEAD_SCHEDULED_RETENTION_DAYS = 30;
/** How often a running scheduled task refreshes its job's lock. Well below LOCK_TIMEOUT_MS. */
export const SCHEDULED_HEARTBEAT_MS = 60_000;
