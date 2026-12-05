import "server-only";
import type { JobStatus } from "@/generated/prisma/enums";
import pg from "pg";
import { db } from "../db";
import { env } from "../env";
import { logger } from "../logger";
import { reportError } from "../observability/reporter";
import { enqueue } from "./queue";
import { SCHEDULED_HEARTBEAT_MS } from "./constants";
import type { JobContext } from "./registry";
import { reclaimStuckJobs } from "./runner";
import { SCHEDULE, type ScheduledTask } from "./schedule";
import type { JobPayloads } from "./types";

/**
 * Scheduler: runs the tasks in ./schedule.ts through the job queue. Each tick (the worker every 30 s,
 * or POST /api/cron/run-jobs) enqueues one `scheduled-task` job per task whose current slot has no
 * job yet. The dedupe key `schedule:<task>:<slot start>` makes that a singleton per slot, however
 * many workers or cron calls tick at once. The job then runs the task under a session advisory lock
 * held for the whole run, so a slow run never overlaps a later slot's run of the same task, and a
 * heartbeat keeps the job claimed while it runs; retries and DEAD come from the queue.
 */

/** Start of the slot `now` falls in: `everyMs` intervals counted from the Unix epoch (UTC). */
export function slotStart(now: Date, everyMs: number) {
  return new Date(Math.floor(now.getTime() / everyMs) * everyMs);
}

export function scheduleDedupeKey(task: string, slot: Date) {
  return `schedule:${task}:${slot.toISOString()}`;
}

/** Enqueues the current slot's job of every task that has none yet. Returns the names of the tasks enqueued. */
export async function enqueueDueTasks(now = new Date(), schedule: readonly ScheduledTask[] = SCHEDULE) {
  const enqueued: string[] = [];
  for (const task of schedule) {
    const slot = slotStart(now, task.everyMs);
    const id = await enqueue("scheduled-task", { task: task.name, slot: slot.toISOString() }, { dedupeKey: scheduleDedupeKey(task.name, slot) });
    if (id) enqueued.push(task.name);
  }
  if (enqueued.length > 0) logger.info("scheduler.enqueued", { tasks: enqueued });
  return enqueued;
}

/** One scheduler tick: releases jobs abandoned by crashed workers, then enqueues the due tasks. */
export async function schedulerTick(now = new Date()) {
  const { reclaimed } = await reclaimStuckJobs();
  const scheduled = await enqueueDueTasks(now);
  return { reclaimed, scheduled };
}

/** Lock key of a task: `pg_*advisory_lock(hashtext(key))`. */
const lockKey = (task: string) => `schedule:${task}`;

export type RunTaskOptions = {
  /**
   * Called every `heartbeatMs` while the task runs (the job handler refreshes its job's lock with it).
   * Each beat also checks the lock's connection and logs `scheduled_task.lock_lost` if it is gone.
   */
  heartbeat?: () => Promise<void>;
  heartbeatMs?: number | undefined;
};

/**
 * Runs a task while holding a session-level advisory lock on its name, taken on a dedicated
 * connection (not a pooled Prisma transaction, which would time out and release it mid-run). The
 * lock is held for the whole run and released in `finally`; if the process dies the connection
 * closes and Postgres frees it. The lock is only as durable as that connection: if it drops mid-run
 * the lock is gone (logged as `scheduled_task.lock_lost` on the next heartbeat) and a later run
 * could overlap, which is one more reason tasks must be idempotent. While another run holds it (a slow run that spilled into the next
 * slot, or a retry), this one is skipped: not a failure, since that run does the work. Errors are
 * logged with the task name and rethrown, so the queue retries the job.
 */
export async function runScheduledTask(task: ScheduledTask, opts: RunTaskOptions = {}): Promise<{ skipped: boolean; result?: unknown }> {
  const started = Date.now();
  const key = lockKey(task.name);
  // keepAlive lets a silently dead connection (and so a lost lock) be detected by TCP.
  const client = new pg.Client({ connectionString: env().DATABASE_URL, keepAlive: true });
  // A dropped connection emits "error" on the client; without a listener it would crash the process.
  client.on("error", (err) => logger.warn("scheduled_task.lock_connection_error", { err, task: task.name }));
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let locked = false;
  try {
    await client.connect();
    const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [key]);
    locked = rows[0]?.locked === true;
    if (!locked) {
      logger.info("scheduled_task.skipped", { task: task.name, reason: "another run holds the lock" });
      return { skipped: true };
    }
    let lockLost = false;
    heartbeat = setInterval(() => {
      // The lock lives on this connection: if it dropped, Postgres freed the lock and another run may start.
      client.query("SELECT 1").catch((err) => {
        if (lockLost) return;
        lockLost = true;
        logger.error("scheduled_task.lock_lost", { err, task: task.name });
        void reportError(err, { source: "scheduler", event: "scheduled_task.lock_lost", tags: { task: task.name } });
      });
      opts.heartbeat?.().catch((err) => logger.warn("scheduled_task.heartbeat_failed", { err, task: task.name }));
    }, opts.heartbeatMs ?? SCHEDULED_HEARTBEAT_MS);
    const result = await task.run();
    logger.info("scheduled_task.done", { task: task.name, ms: Date.now() - started, result });
    return { skipped: false, result };
  } catch (err) {
    logger.error("scheduled_task.failed", { err, task: task.name, ms: Date.now() - started });
    throw err;
  } finally {
    clearInterval(heartbeat);
    // Closing the session would free the lock too; unlocking first keeps that explicit.
    if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [key]).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

/**
 * Handler of the `scheduled-task` job. While the task runs it refreshes the job's `lockedAt` (only
 * while this worker still holds the claim), so the stuck-job reclaim never hands a live long run to
 * another worker. A task removed from the schedule while its job was queued is dropped.
 */
export async function runScheduledJob(
  payload: JobPayloads["scheduled-task"],
  ctx: JobContext,
  opts: { schedule?: readonly ScheduledTask[]; heartbeatMs?: number } = {},
) {
  const task = (opts.schedule ?? SCHEDULE).find((t) => t.name === payload.task);
  if (!task) {
    logger.warn("scheduled_task.unknown", { task: payload.task, slot: payload.slot });
    return;
  }
  await runScheduledTask(task, {
    heartbeatMs: opts.heartbeatMs,
    heartbeat: async () => {
      await db.job.updateMany({ where: { id: ctx.jobId, status: "RUNNING", lockedBy: ctx.workerId }, data: { lockedAt: new Date() } });
    },
  });
}

export type ScheduledTaskStatus = {
  name: string;
  description: string;
  everyMs: number;
  lastSuccessAt: Date | null;
  lastFailure: { at: Date; status: JobStatus; error: string | null } | null;
};

/**
 * Each task's last success (a DONE job, which includes a run skipped because another held the lock)
 * and last failure (FAILED, i.e. retrying, or DEAD) when it is newer than the last success, derived
 * from the Job rows. DONE jobs are purged
 * after 7 days, so a task with no success in that window shows none.
 */
export async function scheduledTasksOverview(schedule: readonly ScheduledTask[] = SCHEDULE): Promise<ScheduledTaskStatus[]> {
  const rows = await db.$queryRaw<{ task: string; status: JobStatus; updatedAt: Date; lastError: string | null }[]>`
    SELECT DISTINCT ON (payload->>'task', status = 'DONE') payload->>'task' AS task, status, "updatedAt", "lastError"
    FROM "Job"
    WHERE type = 'scheduled-task' AND status IN ('DONE', 'FAILED', 'DEAD')
    ORDER BY payload->>'task', status = 'DONE', "updatedAt" DESC`;
  return schedule.map((t) => {
    const success = rows.find((r) => r.task === t.name && r.status === "DONE");
    const failure = rows.find((r) => r.task === t.name && r.status !== "DONE");
    return {
      name: t.name,
      description: t.description,
      everyMs: t.everyMs,
      lastSuccessAt: success?.updatedAt ?? null,
      // A failure older than the last success is resolved: not shown.
      lastFailure: failure && (!success || failure.updatedAt > success.updatedAt) ? { at: failure.updatedAt, status: failure.status, error: failure.lastError } : null,
    };
  });
}
