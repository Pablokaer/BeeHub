import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Set before the env module is first read: enables /api/metrics and the DB query timing.
vi.hoisted(() => {
  process.env.METRICS_TOKEN = "metrics-test-token";
});
// connection() needs a request scope; route handlers are called directly here.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => undefined }));

const { db } = await import("@/server/db");
const { enqueue } = await import("@/server/jobs/queue");
const { reclaimStuckJobs, runJobs } = await import("@/server/jobs/runner");
const { jobHandlers } = await import("@/server/jobs/registry");
const { logger } = await import("@/server/logger");
const { resetMetrics } = await import("@/server/observability/metrics");
const { setErrorReporter } = await import("@/server/observability/reporter");
const { GET } = await import("@/app/api/metrics/route");
const { resetDb } = await import("../helpers");
import type { JobHandlers } from "@/server/jobs/registry";
import type { ErrorReport } from "@/server/observability/reporter";

const scrape = (token?: string) => GET(new NextRequest("http://localhost/api/metrics", { headers: token ? { authorization: `Bearer ${token}` } : {} }));

describe("observability of background jobs", () => {
  let reports: ErrorReport[];
  beforeEach(async () => {
    await resetDb();
    resetMetrics();
    reports = [];
    setErrorReporter({ report: (r) => void reports.push(r) });
  });
  afterEach(() => {
    setErrorReporter(null);
    vi.restoreAllMocks();
  });

  it("runs each job in a context (its log lines carry jobId) and reports failures, scrubbed", async () => {
    const lines: Record<string, unknown>[] = [];
    vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(JSON.parse(l)));
    const handlers: JobHandlers = {
      ...jobHandlers,
      "notify-matching-members": async () => {
        logger.error("inside.handler");
        throw new Error("SMTP refused smtp://user:pass@mail.host for x@y.org");
      },
    };
    const id = await enqueue("notify-matching-members", { opportunityId: "o1", actorId: "a1" }, { maxAttempts: 2 });
    await runJobs({ workerId: "t", handlers });
    expect(lines.find((l) => l.event === "inside.handler")).toMatchObject({ jobId: id, jobType: "notify-matching-members" });
    expect(reports).toMatchObject([
      { source: "job", event: "job.failed", jobId: id, error: { message: "SMTP refused [url] for [address]" }, tags: { type: "notify-matching-members", attempt: 1, maxAttempts: 2 } },
    ]);

    await db.job.update({ where: { id: id! }, data: { runAt: new Date() } });
    await runJobs({ workerId: "t", handlers });
    expect(reports.map((r) => r.event)).toEqual(["job.failed", "job.dead"]);

    const text = await (await scrape("metrics-test-token")).text();
    expect(text).toContain('beehub_jobs_total{type="notify-matching-members",outcome="failed"} 1');
    expect(text).toContain('beehub_jobs_total{type="notify-matching-members",outcome="dead"} 1');
    expect(text).toContain('beehub_errors_total{source="job"} 2');
    expect(text).toContain('beehub_jobs{status="DEAD"} 1');
  });

  it("reports scheduled-task failures as scheduler errors with the task name", async () => {
    const handlers: JobHandlers = { ...jobHandlers, "scheduled-task": async () => Promise.reject(new Error("task broke")) };
    await enqueue("scheduled-task", { task: "purge-jobs", slot: new Date(0).toISOString() });
    await runJobs({ workerId: "t", handlers });
    expect(reports).toMatchObject([{ source: "scheduler", event: "job.failed", tags: { type: "scheduled-task", task: "purge-jobs" } }]);
  });

  it("reports jobs that die because their lock expired", async () => {
    const id = await enqueue("notify-matching-members", { opportunityId: "o1", actorId: "a1" }, { maxAttempts: 1 });
    await db.job.update({ where: { id: id! }, data: { status: "RUNNING", attempts: 1, lockedAt: new Date(Date.now() - 3_600_000), lockedBy: "gone" } });
    await reclaimStuckJobs();
    expect(reports).toMatchObject([{ source: "job", event: "job.dead", jobId: id, tags: { reason: "lock_expired" } }]);
  });
});

describe("GET /api/metrics", () => {
  beforeEach(async () => {
    await resetDb();
    resetMetrics();
  });

  it("requires the bearer token", async () => {
    expect((await scrape()).status).toBe(403);
    expect((await scrape("wrong-token-same-len")).status).toBe(403);
    // Same string length as the token, more bytes: rejected, not a 500.
    expect((await scrape("\u00e9".repeat("metrics-test-token".length))).status).toBe(403);
  });

  it("returns Prometheus text with the queue gauges and DB query timings", async () => {
    await enqueue("notify-matching-members", { opportunityId: "o1", actorId: "a1" }, { runAt: new Date(Date.now() - 90_000) });
    await enqueue("notify-matching-members", { opportunityId: "o2", actorId: "a1" }, { runAt: new Date(Date.now() + 3_600_000) });
    const res = await scrape("metrics-test-token");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain; version=0.0.4");
    const text = await res.text();
    expect(text).toContain('beehub_jobs{status="PENDING"} 2');
    expect(text).toContain('beehub_jobs{status="DEAD"} 0');
    const lag = Number(/^beehub_jobs_oldest_due_seconds (\S+)$/m.exec(text)?.[1]);
    expect(lag).toBeGreaterThanOrEqual(89);
    expect(lag).toBeLessThan(200);
    expect(text).toContain('beehub_scheduled_task_last_success_timestamp_seconds{task="purge-jobs"} 0');
    expect(text).toContain('beehub_scheduled_task_interval_seconds{task="purge-expired-auth"} 86400');
    expect(text).toContain("beehub_db_up 1");
    expect(Number(/^beehub_db_query_duration_seconds_count (\d+)$/m.exec(text)?.[1])).toBeGreaterThan(0);
  });
});
