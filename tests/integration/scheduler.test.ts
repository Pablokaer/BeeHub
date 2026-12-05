import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { purgeExpiredAuth } from "@/server/auth/purge";
import { logger } from "@/server/logger";
import { jobDeadHandlers, jobHandlers, type JobHandlers } from "@/server/jobs/registry";
import { purgeDeadScheduledJobs, reclaimStuckJobs, runJobs } from "@/server/jobs/runner";
import { SCHEDULE, type ScheduledTask } from "@/server/jobs/schedule";
import { enqueueDueTasks, runScheduledJob, runScheduledTask, scheduledTasksOverview, scheduleDedupeKey, slotStart } from "@/server/jobs/scheduler";
import { createUser, drainJobs, resetDb } from "../helpers";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date("2026-12-04T10:15:30.000Z");

const testTask = (name: string, run: () => Promise<unknown> = async () => "ok"): ScheduledTask => ({ name, everyMs: HOUR, description: name, run });
/** Queue handlers that run `scheduled-task` jobs against `schedule` instead of the real one. */
const handlersFor = (schedule: ScheduledTask[], heartbeatMs?: number): JobHandlers => ({ ...jobHandlers, "scheduled-task": (p, ctx) => runScheduledJob(p, ctx, { schedule, ...(heartbeatMs === undefined ? {} : { heartbeatMs }) }) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Advisory locks held in the test database (scheduled task locks are the only ones the app takes); other databases' are ignored. */
async function advisoryLocks() {
  const [row] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_locks
    WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
  return row!.n;
}

describe("slotStart", () => {
  it("floors the time to the interval, counted from the epoch (UTC)", () => {
    expect(slotStart(NOW, HOUR).toISOString()).toBe("2026-12-04T10:00:00.000Z");
    expect(slotStart(NOW, DAY).toISOString()).toBe("2026-12-04T00:00:00.000Z");
    expect(slotStart(NOW, 15 * 60_000).toISOString()).toBe("2026-12-04T10:15:00.000Z");
    expect(slotStart(new Date("2026-12-04T10:00:00.000Z"), HOUR).toISOString()).toBe("2026-12-04T10:00:00.000Z");
    expect(scheduleDedupeKey("purge-jobs", slotStart(NOW, HOUR))).toBe("schedule:purge-jobs:2026-12-04T10:00:00.000Z");
  });
});

describe("scheduler", () => {
  beforeEach(resetDb);
  afterEach(() => vi.restoreAllMocks());

  it("enqueues each task once per slot, and again in a new slot", async () => {
    const names = SCHEDULE.map((t) => t.name);
    expect(await enqueueDueTasks(NOW)).toEqual(names);
    // A second tick in the same slot (another worker, or the next poll) adds nothing.
    expect(await enqueueDueTasks(new Date(NOW.getTime() + 20 * 60_000))).toEqual([]);
    expect(await db.job.count({ where: { type: "scheduled-task" } })).toBe(names.length);
    const job = await db.job.findFirstOrThrow({ where: { dedupeKey: "schedule:purge-jobs:2026-12-04T10:00:00.000Z" } });
    expect(job.payload).toEqual({ task: "purge-jobs", slot: "2026-12-04T10:00:00.000Z" });

    // The next hour is a new slot for the hourly tasks, not for the daily one.
    const hourly = SCHEDULE.filter((t) => t.everyMs === HOUR).map((t) => t.name);
    expect(await enqueueDueTasks(new Date(NOW.getTime() + HOUR))).toEqual(hourly);
    expect(hourly).not.toContain("purge-expired-auth");
    expect(await db.job.count({ where: { type: "scheduled-task" } })).toBe(names.length + hourly.length);
  });

  it("creates a single job per task when ticks run concurrently", async () => {
    const results = await Promise.all([enqueueDueTasks(NOW), enqueueDueTasks(NOW), enqueueDueTasks(NOW)]);
    expect(results.flat().sort()).toEqual(SCHEDULE.map((t) => t.name).sort());
    const rows = await db.job.groupBy({ by: ["dedupeKey"], where: { type: "scheduled-task" }, _count: { _all: true } });
    expect(rows).toHaveLength(SCHEDULE.length);
    expect(rows.every((r) => r._count._all === 1)).toBe(true);
  });

  it("skips a run while another run of the same task holds its advisory lock", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let runs = 0;
    const slow = testTask("test-slow", async () => {
      runs++;
      await gate;
      return "slow done";
    });
    const first = runScheduledTask(slow);
    await vi.waitFor(() => expect(runs).toBe(1));

    const info = vi.spyOn(logger, "info");
    expect(await runScheduledTask(slow)).toEqual({ skipped: true });
    expect(runs).toBe(1);
    expect(info).toHaveBeenCalledWith("scheduled_task.skipped", expect.objectContaining({ task: "test-slow" }));
    // Another task is not blocked by it.
    expect(await runScheduledTask(testTask("test-other"))).toEqual({ skipped: false, result: "ok" });

    expect(await advisoryLocks()).toBe(1);

    release();
    expect(await first).toEqual({ skipped: false, result: "slow done" });
    // The lock is released when the run succeeds.
    expect(await advisoryLocks()).toBe(0);
    expect((await runScheduledTask(slow)).skipped).toBe(false);
    expect(runs).toBe(2);
  });

  it("keeps a long run claimed with its heartbeat: not reclaimed, not run twice, and DONE at the end", async () => {
    let runs = 0;
    let concurrent = 0;
    let maxConcurrent = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const schedule = [testTask("test-long", async () => {
      runs++;
      maxConcurrent = Math.max(maxConcurrent, ++concurrent);
      await gate; // held open until the mid-run checks are done, however slow the machine

      concurrent--;
      return "long done";
    })];
    await enqueueDueTasks(NOW, schedule);
    // Heartbeat every 100 ms; the stuck-job reclaim below uses a 500 ms lock timeout, so without the
    // heartbeat the job would be reclaimed (and retried by another worker) after the first wait.
    const worker = runJobs({ workerId: "w1", handlers: handlersFor(schedule, 100) });
    await vi.waitFor(() => expect(runs).toBe(1));
    for (let i = 0; i < 3; i++) {
      await sleep(350);
      expect(await reclaimStuckJobs(500)).toEqual({ reclaimed: 0 });
      // A second worker finds nothing to claim, and a direct run of the task skips on the lock.
      expect(await runJobs({ workerId: "w2", handlers: handlersFor(schedule, 100) })).toMatchObject({ claimed: 0 });
    }
    expect((await db.job.findFirstOrThrow({ where: { type: "scheduled-task" } })).status).toBe("RUNNING");
    expect(await runScheduledTask(schedule[0]!)).toEqual({ skipped: true });

    release();
    expect(await worker).toMatchObject({ claimed: 1, done: 1, failed: 0, dead: 0 });
    expect(await db.job.findFirstOrThrow({ where: { type: "scheduled-task" } })).toMatchObject({ status: "DONE", attempts: 1, lockedBy: null });
    expect(runs).toBe(1);
    expect(maxConcurrent).toBe(1);
    expect(await advisoryLocks()).toBe(0);
  });

  it("marks a skipped job DONE, not failed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started = false;
    const schedule = [testTask("test-overlap", async () => {
      started = true;
      await gate;
    })];
    const first = runScheduledTask(schedule[0]!);
    await vi.waitFor(() => expect(started).toBe(true));
    await enqueueDueTasks(NOW, schedule);
    expect(await runJobs({ workerId: "t", handlers: handlersFor(schedule) })).toMatchObject({ claimed: 1, done: 1, failed: 0 });
    release();
    await first;
  });

  it("logs a failing task by name, retries it, and logs scheduled_task.dead when it is out of attempts", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let broken = true;
    const schedule = [testTask("test-broken", async () => {
      if (broken) throw new Error("disk on fire");
      return "fixed";
    })];
    await enqueueDueTasks(NOW, schedule);
    expect(await runJobs({ workerId: "t", handlers: handlersFor(schedule) })).toMatchObject({ claimed: 1, failed: 1 });
    const failed = await db.job.findFirstOrThrow({ where: { type: "scheduled-task" } });
    expect(failed).toMatchObject({ status: "FAILED", lastError: "Error: disk on fire" });
    expect(errors.mock.calls.some(([line]) => String(line).includes('"scheduled_task.failed"') && String(line).includes('"test-broken"'))).toBe(true);
    // The lock is released when the run fails.
    expect(await advisoryLocks()).toBe(0);

    const [status] = await scheduledTasksOverview(schedule);
    expect(status).toMatchObject({ name: "test-broken", lastSuccessAt: null, lastFailure: { status: "FAILED", error: "Error: disk on fire" } });

    // Last attempt: DEAD, and the dead hook logs it.
    await db.job.update({ where: { id: failed.id }, data: { runAt: new Date(0), maxAttempts: 2 } });
    expect(await runJobs({ workerId: "t", handlers: handlersFor(schedule), deadHandlers: jobDeadHandlers })).toMatchObject({ dead: 1 });
    expect(errors.mock.calls.some(([line]) => String(line).includes('"scheduled_task.dead"') && String(line).includes('"test-broken"'))).toBe(true);
    expect((await scheduledTasksOverview(schedule))[0]!.lastFailure?.status).toBe("DEAD");

    // The next slot succeeds: the older failure is no longer reported.
    broken = false;
    await enqueueDueTasks(new Date(NOW.getTime() + HOUR), schedule);
    expect(await runJobs({ workerId: "t", handlers: handlersFor(schedule) })).toMatchObject({ done: 1 });
    const [recovered] = await scheduledTasksOverview(schedule);
    expect(recovered!.lastSuccessAt).toBeInstanceOf(Date);
    expect(recovered!.lastFailure).toBeNull();
  });

  it("purges dead scheduled-task jobs after 30 days, and nothing else", async () => {
    const old = new Date(Date.now() - 31 * DAY);
    await db.job.createMany({
      data: [
        { id: "dead-old", type: "scheduled-task", payload: {}, status: "DEAD", dedupeKey: "a" },
        { id: "dead-recent", type: "scheduled-task", payload: {}, status: "DEAD", dedupeKey: "b" },
        { id: "failed-old", type: "scheduled-task", payload: {}, status: "FAILED", dedupeKey: "c" },
        { id: "dead-email-old", type: "send-email", payload: {}, status: "DEAD", dedupeKey: "d" },
      ],
    });
    await db.$executeRaw`UPDATE "Job" SET "updatedAt" = ${old} WHERE id <> 'dead-recent'`;
    expect(await purgeDeadScheduledJobs()).toEqual({ purged: 1 });
    expect((await db.job.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((j) => j.id)).toEqual(["dead-email-old", "dead-recent", "failed-old"]);
  });

  it("drops a job whose task is no longer in the schedule", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(runScheduledJob({ task: "retired-task", slot: NOW.toISOString() }, { jobId: "j", attempt: 1, workerId: "t" })).resolves.toBeUndefined();
  });

  it("runs the real schedule through the queue: digests are queued and every task reports a success", async () => {
    const member = await createUser();
    await db.notification.createMany({
      data: [1, 2].map((i) => ({ userId: member.id, type: "CONNECTION_REQUEST" as const, href: "/network/requests", text: `Update ${i}`, emailStatus: "QUEUED" as const })),
    });
    await enqueueDueTasks();
    await drainJobs();
    expect(await db.job.count({ where: { type: "scheduled-task", status: "DONE" } })).toBe(SCHEDULE.length);
    expect(await db.emailOutbox.count({ where: { kind: "notification-digest", userId: member.id } })).toBe(1);
    expect(await db.notification.count({ where: { userId: member.id, emailOutboxId: null } })).toBe(0);
    const overview = await scheduledTasksOverview();
    expect(overview.map((t) => t.name)).toEqual(SCHEDULE.map((t) => t.name));
    expect(overview.every((t) => t.lastSuccessAt instanceof Date && t.lastFailure === null)).toBe(true);
  });
});

describe("purgeExpiredAuth", () => {
  beforeEach(resetDb);

  it("deletes only sessions and tokens that expired or were used more than a day ago", async () => {
    const user = await createUser();
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const ahead = (ms: number) => new Date(now.getTime() + ms);
    await db.session.createMany({
      data: [
        { id: "s-old-expired", userId: user.id, tokenHash: "s1", expiresAt: ago(2 * DAY) },
        { id: "s-just-expired", userId: user.id, tokenHash: "s2", expiresAt: ago(HOUR) },
        { id: "s-valid", userId: user.id, tokenHash: "s3", expiresAt: ahead(DAY), createdAt: ago(30 * DAY) },
      ],
    });
    await db.authToken.createMany({
      data: [
        { id: "t-old-expired", userId: user.id, type: "EMAIL_VERIFY", tokenHash: "t1", expiresAt: ago(2 * DAY) },
        { id: "t-old-used", userId: user.id, type: "PASSWORD_RESET", tokenHash: "t2", expiresAt: ahead(DAY), usedAt: ago(2 * DAY) },
        { id: "t-just-used", userId: user.id, type: "PASSWORD_RESET", tokenHash: "t3", expiresAt: ahead(HOUR), usedAt: ago(HOUR) },
        { id: "t-just-expired", userId: user.id, type: "EMAIL_VERIFY", tokenHash: "t4", expiresAt: ago(HOUR) },
        { id: "t-valid", userId: user.id, type: "EMAIL_VERIFY", tokenHash: "t5", expiresAt: ahead(HOUR), createdAt: ago(3 * DAY) },
      ],
    });

    expect(await purgeExpiredAuth(now)).toEqual({ sessions: 1, tokens: 2 });
    expect((await db.session.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((s) => s.id)).toEqual(["s-just-expired", "s-valid"]);
    expect((await db.authToken.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((t) => t.id)).toEqual(["t-just-expired", "t-just-used", "t-valid"]);
    expect(await purgeExpiredAuth(now)).toEqual({ sessions: 0, tokens: 0 });
  });
});
