import "server-only";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db, type Tx } from "../db";
import { env } from "../env";
import { logger } from "../logger";
import { reportError } from "../observability/reporter";
import type { JobPayloads, JobType } from "./types";

export type EnqueueOptions = {
  /** Earliest time the job may run (default: now). */
  runAt?: Date;
  /** Idempotency key: while a job with this key exists (until it is purged), enqueueing again is a no-op. */
  dedupeKey?: string;
  /** Attempts before the job becomes DEAD (default 5). */
  maxAttempts?: number;
  /**
   * Transaction to write the job in, so it is committed (or rolled back) together with the domain
   * change that caused it (outbox). Workers cannot see the job before the transaction commits.
   */
  tx?: Tx;
};

export const DEFAULT_MAX_ATTEMPTS = 5;

/**
 * Adds a background job. Returns its id, or null when a job with the same dedupeKey already exists.
 * Uses ON CONFLICT DO NOTHING, so a duplicate key never aborts the caller's transaction.
 */
export async function enqueue<T extends JobType>(type: T, payload: JobPayloads[T], opts: EnqueueOptions = {}): Promise<string | null> {
  const id = randomUUID();
  const { count } = await (opts.tx ?? db).job.createMany({
    data: [
      {
        id,
        type,
        payload: payload as Prisma.InputJsonValue,
        runAt: opts.runAt ?? new Date(),
        maxAttempts: opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        dedupeKey: opts.dedupeKey ?? null,
      },
    ],
    skipDuplicates: true,
  });
  return count > 0 ? id : null;
}

/**
 * With JOBS_INLINE (test environments without a worker), runs the pending jobs now. Call it after the
 * transaction that enqueued them has committed. A no-op otherwise. Never throws: job failures are
 * recorded on the job, and the request that enqueued them has already succeeded.
 */
let warnedInline = false;

export async function flushInlineJobs() {
  if (!env().JOBS_INLINE) return;
  if (!warnedInline) {
    warnedInline = true;
    logger.warn("jobs.inline_mode", { message: "JOBS_INLINE is on: background jobs run inside requests. For test environments only." });
  }
  try {
    // Loaded lazily: the runner imports the handlers, which import the services that enqueue.
    const { drainJobs } = await import("./runner");
    await drainJobs({ workerId: "inline" });
  } catch (err) {
    logger.error("jobs.inline_failed", { err });
    await reportError(err, { source: "job", event: "jobs.inline_failed" });
  }
}
