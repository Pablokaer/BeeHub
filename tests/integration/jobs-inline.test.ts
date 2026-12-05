import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { enqueue, flushInlineJobs } from "@/server/jobs/queue";
import { createPost } from "@/server/posts";
import { SCHEDULE } from "@/server/jobs/schedule";
import { POST as runJobsRoute } from "@/app/api/cron/run-jobs/route";
import { createUser, resetDb } from "../helpers";

// The env module caches its values; this file controls JOBS_INLINE and CRON_SECRET through a mock.
const settings = vi.hoisted(() => ({ JOBS_INLINE: false, CRON_SECRET: "test-cron-secret" }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/env")>();
  return { ...actual, env: () => ({ ...actual.env(), ...settings }) };
});

const cronRequest = (token?: string) =>
  new NextRequest("http://localhost/api/cron/run-jobs", { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("JOBS_INLINE", () => {
  beforeEach(resetDb);

  it("leaves jobs to the worker when unset", async () => {
    settings.JOBS_INLINE = false;
    const author = await createUser();
    const friend = await createUser({ username: "inlinefriend" });
    await createPost(author, { actingAs: "user", type: "TEXT", body: "Hi @inlinefriend", imageKeys: [] });
    expect(await db.notification.count({ where: { userId: friend.id, type: "MENTION" } })).toBe(0);
    expect(await db.job.count({ where: { status: "PENDING" } })).toBe(1);
    await flushInlineJobs(); // a no-op
    expect(await db.job.count({ where: { status: "PENDING" } })).toBe(1);
  });

  it("runs the jobs right after the action when set", async () => {
    settings.JOBS_INLINE = true;
    try {
      const author = await createUser();
      const friend = await createUser({ username: "inlinefriend2" });
      await createPost(author, { actingAs: "user", type: "TEXT", body: "Hi @inlinefriend2", imageKeys: [] });
      expect(await db.notification.count({ where: { userId: friend.id, type: "MENTION" } })).toBe(1);
      expect(await db.job.count({ where: { status: "DONE" } })).toBe(1);
    } finally {
      settings.JOBS_INLINE = false;
    }
  });
});

describe("POST /api/cron/run-jobs", () => {
  beforeEach(resetDb);

  it("refuses requests without the right bearer token", async () => {
    await enqueue("notify-matching-members", { opportunityId: "missing", actorId: "a" });
    expect((await runJobsRoute(cronRequest())).status).toBe(403);
    expect((await runJobsRoute(cronRequest("wrong-secret-value"))).status).toBe(403);
    expect(await db.job.count({ where: { status: "PENDING" } })).toBe(1);
  });

  it("schedules the due recurring tasks, then runs a bounded batch with the secret", async () => {
    // Both calls must fall in the same slot. On the real clock a run that straddles a full hour sees the
    // six hourly tasks due again on the second call ("claimed 6, expected 0", #221), so the clock stands
    // still (only Date: timers, and so the scheduled tasks' heartbeats, run normally).
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      await enqueue("notify-matching-members", { opportunityId: "missing", actorId: "a" });
      const res = await runJobsRoute(cronRequest("test-cron-secret"));
      expect(res.status).toBe(200);
      const tasks = SCHEDULE.map((t) => t.name);
      expect(await res.json()).toEqual({ claimed: 1 + tasks.length, done: 1 + tasks.length, failed: 0, dead: 0, reclaimed: 0, scheduled: tasks });
      expect(await db.job.count({ where: { type: "scheduled-task", status: "DONE" } })).toBe(tasks.length);

      // A second call in the same slot schedules nothing new.
      const again = await runJobsRoute(cronRequest("test-cron-secret"));
      expect(await again.json()).toMatchObject({ claimed: 0, scheduled: [] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("schedules the hourly tasks again once the next hour starts", async () => {
    // The boundary the test above used to straddle by accident, pinned on purpose: a few ms before a full hour.
    const HOUR = 3_600_000;
    const beforeTheHour = Math.ceil(Date.now() / HOUR) * HOUR - 5;
    vi.useFakeTimers({ toFake: ["Date"], now: beforeTheHour });
    try {
      const first = await runJobsRoute(cronRequest("test-cron-secret"));
      expect((await first.json()).scheduled).toEqual(SCHEDULE.map((t) => t.name));
      vi.setSystemTime(beforeTheHour + 10);
      const hourly = SCHEDULE.filter((t) => t.everyMs === HOUR).map((t) => t.name);
      // Only the hourly tasks, unless the new hour also starts a new day.
      const expected = new Date(beforeTheHour + 10).getUTCHours() === 0 ? SCHEDULE.map((t) => t.name) : hourly;
      const again = await runJobsRoute(cronRequest("test-cron-secret"));
      expect(await again.json()).toMatchObject({ claimed: expected.length, scheduled: expected });
    } finally {
      vi.useRealTimers();
    }
  });
});
