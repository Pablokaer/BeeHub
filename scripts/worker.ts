/**
 * Background job worker: npm run worker (docker compose runs it as the `worker` service).
 * Polls the Job table and runs due jobs. It is also the scheduler: every 30 s it releases jobs
 * abandoned by crashed workers and enqueues the recurring tasks that are due (src/server/jobs/schedule.ts;
 * one job per task and slot, however many workers run). On SIGTERM or SIGINT it claims no more jobs,
 * finishes the current batch, closes the database pool and exits. A batch still running after
 * WORKER_SHUTDOWN_TIMEOUT_MS is abandoned (exit code 1): its RUNNING jobs are released by the
 * stuck-job reclaim and retried, so keep the timeout below the platform's kill grace period.
 *
 *   JOBS_POLL_MS                wait between polls when the queue is empty (default 1000)
 *   JOBS_BATCH_SIZE             jobs claimed per batch (default 10)
 *   WORKER_SHUTDOWN_TIMEOUT_MS  longest wait for the current batch on shutdown (default 25000)
 *   WORKER_HEARTBEAT_FILE       file touched on every loop iteration, for a container health check
 *                               (unset: none; the Docker `worker` image sets it and checks its age)
 *
 * Errors are logged and handed to the error reporter chosen by ERROR_REPORTER (default: the built-in
 * log/OpenTelemetry adapter, src/server/observability/reporters.ts), installed at the start of main(),
 * as in src/instrumentation.ts: failed jobs (job.failed, job.dead), loop failures, and uncaught
 * exceptions or unhandled rejections (which then exit with code 1, as Node.js does by default).
 */
import "dotenv/config";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { logger } from "../src/server/logger";
import { reportError } from "../src/server/observability/reporter";
import { installErrorReporter } from "../src/server/observability/reporters";
import { installProcessErrorHandlers } from "../src/server/observability/process-errors";
import { runJobs } from "../src/server/jobs/runner";
import { schedulerTick } from "../src/server/jobs/scheduler";
import { beginShutdown, runShutdownHooks } from "../src/server/shutdown";

const POLL_MS = Math.max(100, Number(process.env.JOBS_POLL_MS) || 1000);
const BATCH_SIZE = Math.max(1, Number(process.env.JOBS_BATCH_SIZE) || 10);
const SHUTDOWN_TIMEOUT_MS = Math.max(1000, Number(process.env.WORKER_SHUTDOWN_TIMEOUT_MS) || 25_000);
const SCHEDULER_TICK_MS = 30_000;
const HEARTBEAT_FILE = process.env.WORKER_HEARTBEAT_FILE?.trim() || null;
const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

installProcessErrorHandlers({ fields: { workerId } });

let stopping = false;
let wake: (() => void) | null = null;

function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  beginShutdown();
  logger.info("worker.stopping", { workerId, signal });
  wake?.();
  // Do not outlive the platform's grace period silently: give up on a batch that will not finish.
  setTimeout(() => {
    logger.error("worker.shutdown_timed_out", { workerId, timeoutMs: SHUTDOWN_TIMEOUT_MS });
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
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

/**
 * Records that the loop is alive (also while it backs off from database errors: the health check is about a
 * hung process, and the readiness of the database is reported by the app's /api/health/ready).
 */
let heartbeatFailed = false;
async function heartbeat() {
  if (!HEARTBEAT_FILE) return;
  try {
    await writeFile(HEARTBEAT_FILE, String(Date.now()));
    heartbeatFailed = false;
  } catch (err) {
    // Log once per outage, not once per poll.
    if (!heartbeatFailed) logger.warn("worker.heartbeat_failed", { err, workerId });
    heartbeatFailed = true;
  }
}

async function main() {
  await installErrorReporter();
  logger.info("worker.started", { workerId, pollMs: POLL_MS, batchSize: BATCH_SIZE });
  let lastTick = 0;
  while (!stopping) {
    await heartbeat();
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
  // Closes the database pool (registered by src/server/db.ts).
  await runShutdownHooks();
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
