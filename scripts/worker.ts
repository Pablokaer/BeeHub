/**
 * Background job worker: npm run worker (docker compose runs it as the `worker` service).
 * Polls the Job table and runs due jobs. It is also the scheduler: every 30 s it releases jobs
 * abandoned by crashed workers and enqueues the recurring tasks that are due (src/server/jobs/schedule.ts;
 * one job per task and slot, however many workers run). On SIGTERM or SIGINT it finishes the current
 * batch, then exits.
 *
 *   JOBS_POLL_MS     wait between polls when the queue is empty (default 1000)
 *   JOBS_BATCH_SIZE  jobs claimed per batch (default 10)
 *
 * Errors are logged and handed to the error reporter (src/server/observability/reporter.ts), a no-op
 * until an adapter is installed here with setErrorReporter, as in src/instrumentation.ts.
 */
import "dotenv/config";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { db } from "../src/server/db";
import { logger } from "../src/server/logger";
import { reportError } from "../src/server/observability/reporter";
import { runJobs } from "../src/server/jobs/runner";
import { schedulerTick } from "../src/server/jobs/scheduler";

const POLL_MS = Math.max(100, Number(process.env.JOBS_POLL_MS) || 1000);
const BATCH_SIZE = Math.max(1, Number(process.env.JOBS_BATCH_SIZE) || 10);
const SCHEDULER_TICK_MS = 30_000;
const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

let stopping = false;
let wake: (() => void) | null = null;

function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info("worker.stopping", { workerId, signal });
  wake?.();
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

/** Sleeps for `ms`, or until a shutdown signal arrives. */
function idle(ms: number) {
  return new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      wake = null;
      resolve();
    }, ms);
    wake = () => {
      clearTimeout(t);
      wake = null;
      resolve();
    };
  });
}

async function main() {
  logger.info("worker.started", { workerId, pollMs: POLL_MS, batchSize: BATCH_SIZE });
  let lastTick = 0;
  while (!stopping) {
    try {
      if (Date.now() - lastTick >= SCHEDULER_TICK_MS) {
        lastTick = Date.now();
        await schedulerTick();
      }
      const r = await runJobs({ limit: BATCH_SIZE, workerId });
      if (r.claimed > 0) logger.info("worker.batch", { workerId, ...r });
      // A full batch suggests more work is waiting: poll again at once.
      if (r.claimed < BATCH_SIZE) await idle(POLL_MS);
    } catch (err) {
      // Database unavailable or similar: log and back off instead of exiting.
      logger.error("worker.loop_failed", { err, workerId });
      await reportError(err, { source: "worker", event: "worker.loop_failed" });
      await idle(Math.max(POLL_MS, 5000));
    }
  }
  await db.$disconnect();
  logger.info("worker.stopped", { workerId });
}

main().then(
  () => process.exit(0),
  async (err) => {
    logger.error("worker.crashed", { err, workerId });
    await reportError(err, { source: "worker", event: "worker.crashed" });
    process.exit(1);
  },
);
