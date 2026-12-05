import "server-only";
import type { JobStatus } from "@/generated/prisma/enums";
import { db } from "../db";
import { logger } from "../logger";
import { runWithContext } from "../observability/context";
import { jobDuration, jobsTotal } from "../observability/metrics";
import { reportError } from "../observability/reporter";
import { REDACT_MAX_INPUT, redactSecrets } from "../security/redact";
import { jobDeadHandlers, jobHandlers, type JobContext, type JobDeadHandlers, type JobHandlers } from "./registry";

import { DEAD_SCHEDULED_RETENTION_DAYS, DONE_RETENTION_DAYS, LOCK_TIMEOUT_MS } from "./constants";

export { DONE_RETENTION_DAYS, LOCK_TIMEOUT_MS };
const BACKOFF_BASE_MS = 10_000;
const BACKOFF_MAX_MS = 60 * 60_000;

/**
 * Delay before retry number `attempts + 1`: exponential (10 s, 20 s, 40 s, ... up to 1 h) with
 * "equal jitter" (between half and all of the step), so failed jobs don't retry in lockstep.
 */
export function backoffMs(attempts: number, random: () => number = Math.random) {
  const step = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
  return Math.round(step / 2 + (step / 2) * random());
}

type ClaimedJob = { id: string; type: string; payload: unknown; attempts: number; maxAttempts: number };

/**
 * Locks up to `limit` due jobs for this worker. FOR UPDATE SKIP LOCKED lets concurrent workers claim
 * disjoint sets without waiting on each other; the attempt is counted when the job is claimed, so a
 * job whose worker dies still moves towards DEAD.
 */
async function claimJobs(limit: number, workerId: string, now: Date): Promise<ClaimedJob[]> {
  return db.$transaction((tx) =>
    tx.$queryRaw<ClaimedJob[]>`
      WITH next AS (
        SELECT id FROM "Job"
        WHERE status IN ('PENDING', 'FAILED') AND "runAt" <= ${now}
        ORDER BY "runAt", "createdAt"
        LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "Job" j
      SET status = 'RUNNING', attempts = j.attempts + 1, "lockedAt" = ${now}, "lockedBy" = ${workerId}, "updatedAt" = ${now}
      FROM next
      WHERE j.id = next.id
      RETURNING j.id, j.type, j.payload, j.attempts, j."maxAttempts"`,
  );
}

export type RunResult = { claimed: number; done: number; failed: number; dead: number };

/** Claims and runs one batch of due jobs, one at a time. Handler errors are recorded, never thrown. */
export async function runJobs(opts: { limit?: number; workerId: string; handlers?: JobHandlers | undefined; deadHandlers?: JobDeadHandlers | undefined }): Promise<RunResult> {
  const handlers = opts.handlers ?? jobHandlers;
  const deadHandlers = opts.deadHandlers ?? jobDeadHandlers;
  const jobs = await claimJobs(opts.limit ?? 10, opts.workerId, new Date());
  const result: RunResult = { claimed: jobs.length, done: 0, failed: 0, dead: 0 };
  for (const job of jobs) {
    // The lockedBy guard keeps a worker whose lock expired (and was reclaimed) from overwriting the new run.
    const mine = { id: job.id, status: "RUNNING" as const, lockedBy: opts.workerId };
    // The lock timeout applies per job: the lock is refreshed as each job of the batch starts, so jobs
    // waiting behind slow ones are not reclaimed. If it was reclaimed meanwhile, the job is left alone.
    const { count: stillMine } = await db.job.updateMany({ where: mine, data: { lockedAt: new Date() } });
    if (stillMine === 0) {
      logger.warn("job.lock_lost", { jobId: job.id, type: job.type, workerId: opts.workerId });
      continue;
    }
    await runWithContext({ jobId: job.id, jobType: job.type }, async () => {
      const startedAt = performance.now();
      const tags = { type: job.type, attempt: job.attempts, maxAttempts: job.maxAttempts, ...scheduledTaskTag(job) };
      try {
        const handler = handlers[job.type as keyof JobHandlers] as ((payload: unknown, ctx: JobContext) => Promise<void>) | undefined;
        if (!handler) throw new UnknownJobTypeError(job.type);
        await handler(job.payload, { jobId: job.id, attempt: job.attempts, workerId: opts.workerId });
        await db.job.updateMany({ where: mine, data: { status: "DONE", lockedAt: null, lockedBy: null, lastError: null } });
        result.done++;
        recordJob(job.type, "done", startedAt);
      } catch (err) {
        const dead = err instanceof UnknownJobTypeError || job.attempts >= job.maxAttempts;
        const runAt = new Date(Date.now() + backoffMs(job.attempts));
        const { count: recorded } = await db.job.updateMany({
          where: mine,
          data: { status: dead ? "DEAD" : "FAILED", ...(dead ? {} : { runAt }), lockedAt: null, lockedBy: null, lastError: errorText(err) },
        });
        const event = dead ? "job.dead" : "job.failed";
        logger.error(event, { err, jobId: job.id, type: job.type, attempt: job.attempts, maxAttempts: job.maxAttempts, ...(dead ? {} : { retryAt: runAt.toISOString() }) });
        await reportError(err, { source: job.type === "scheduled-task" ? "scheduler" : "job", event, tags });
        recordJob(job.type, dead ? "dead" : "failed", startedAt);
        if (dead && recorded > 0) await runDeadHandler(deadHandlers, job);
        if (dead) result.dead++;
        else result.failed++;
      }
    });
  }
  return result;
}

/** Runs batches until no job is due (or `maxBatches` is reached). Jobs scheduled for later are left alone. */
export async function drainJobs(opts: { workerId: string; batchSize?: number; maxBatches?: number; handlers?: JobHandlers; deadHandlers?: JobDeadHandlers }) {
  const total: RunResult = { claimed: 0, done: 0, failed: 0, dead: 0 };
  for (let i = 0; i < (opts.maxBatches ?? 100); i++) {
    const r = await runJobs({ limit: opts.batchSize ?? 25, workerId: opts.workerId, handlers: opts.handlers, deadHandlers: opts.deadHandlers });
    total.claimed += r.claimed;
    total.done += r.done;
    total.failed += r.failed;
    total.dead += r.dead;
    if (r.claimed === 0) break;
  }
  return total;
}

/** Releases jobs stuck RUNNING past the lock timeout (crashed or killed worker): retried, or DEAD when out of attempts. */
export async function reclaimStuckJobs(lockTimeoutMs = LOCK_TIMEOUT_MS, deadHandlers: JobDeadHandlers = jobDeadHandlers) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - lockTimeoutMs);
  const rows = await db.$queryRaw<{ id: string; type: string; payload: unknown; status: JobStatus }[]>`
    UPDATE "Job" SET
      status = CASE WHEN attempts >= "maxAttempts" THEN 'DEAD'::"JobStatus" ELSE 'FAILED'::"JobStatus" END,
      "runAt" = ${now}, "lockedAt" = NULL, "lockedBy" = NULL,
      "lastError" = 'Lock expired: the worker stopped or took longer than the lock timeout', "updatedAt" = ${now}
    WHERE status = 'RUNNING' AND "lockedAt" < ${cutoff}
    RETURNING id, type, payload, status`;
  if (rows.length > 0) logger.warn("jobs.reclaimed", { count: rows.length });
  for (const job of rows) {
    if (job.status !== "DEAD") continue;
    jobsTotal.inc({ type: job.type, outcome: "dead" });
    await runWithContext({ jobId: job.id, jobType: job.type }, () =>
      reportError(new Error("Lock expired: the worker stopped or took longer than the lock timeout"), {
        source: job.type === "scheduled-task" ? "scheduler" : "job",
        event: "job.dead",
        tags: { type: job.type, reason: "lock_expired", ...scheduledTaskTag(job) },
      }),
    );
    await runDeadHandler(deadHandlers, job);
  }
  return { reclaimed: rows.length };
}

/** Runs the job type's dead hook, if any. Never throws: the job is already recorded as DEAD. */
async function runDeadHandler(deadHandlers: JobDeadHandlers, job: { id: string; type: string; payload: unknown }) {
  const hook = deadHandlers[job.type as keyof JobDeadHandlers] as ((payload: unknown) => Promise<void>) | undefined;
  if (!hook) return;
  try {
    await hook(job.payload);
  } catch (err) {
    logger.error("job.dead_hook_failed", { err, jobId: job.id, type: job.type });
    await reportError(err, { source: "job", event: "job.dead_hook_failed", tags: { type: job.type } });
  }
}

/** Deletes DONE jobs older than `days` (their dedupe keys become reusable). */
export async function purgeDoneJobs(days = DONE_RETENTION_DAYS) {
  const { count } = await db.job.deleteMany({ where: { status: "DONE", updatedAt: { lt: new Date(Date.now() - days * 86_400_000) } } });
  return { purged: count };
}

/** Deletes DEAD `scheduled-task` jobs older than `days`: every slot creates a new job, so a task failing for weeks would pile them up. */
export async function purgeDeadScheduledJobs(days = DEAD_SCHEDULED_RETENTION_DAYS) {
  const { count } = await db.job.deleteMany({ where: { type: "scheduled-task", status: "DEAD", updatedAt: { lt: new Date(Date.now() - days * 86_400_000) } } });
  return { purged: count };
}

/** Number of jobs in each status (all statuses present, zero when empty). */
export async function jobCountsByStatus(): Promise<Record<JobStatus, number>> {
  const rows = await db.job.groupBy({ by: ["status"], _count: { _all: true } });
  const counts: Record<JobStatus, number> = { PENDING: 0, RUNNING: 0, DONE: 0, FAILED: 0, DEAD: 0 };
  for (const r of rows) counts[r.status] = r._count._all;
  return counts;
}

/** Most recent DEAD jobs, for the moderation panel. */
export async function listDeadJobs(take = 20) {
  return db.job.findMany({
    where: { status: "DEAD" },
    orderBy: { updatedAt: "desc" },
    take,
    select: { id: true, type: true, attempts: true, lastError: true, createdAt: true, updatedAt: true },
  });
}

function recordJob(type: string, outcome: "done" | "failed" | "dead", startedAt: number) {
  jobsTotal.inc({ type, outcome });
  jobDuration.observe({ type }, (performance.now() - startedAt) / 1000);
}

/** The task name of a `scheduled-task` job (a name from the schedule, safe to report). */
function scheduledTaskTag(job: { type: string; payload: unknown }): { task?: string } {
  const task = job.type === "scheduled-task" ? (job.payload as { task?: unknown } | null)?.task : undefined;
  return typeof task === "string" ? { task } : {};
}

class UnknownJobTypeError extends Error {
  constructor(type: string) {
    super(`No handler registered for job type "${type}"`);
    this.name = "UnknownJobTypeError";
  }
}

/** Staff can read lastError (moderation jobs panel): no URLs, addresses or tokens. */
function errorText(err: unknown) {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return redactSecrets(text.slice(0, REDACT_MAX_INPUT)).slice(0, 2000);
}
