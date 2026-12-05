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
    await enqueue("notify-matching-members", { opportunityId: "missing", actorId: "a" });
    const res = await runJobsRoute(cronRequest("test-cron-secret"));
    expect(res.status).toBe(200);
    const tasks = SCHEDULE.map((t) => t.name);
    expect(await res.json()).toEqual({ claimed: 1 + tasks.length, done: 1 + tasks.length, failed: 0, dead: 0, reclaimed: 0, scheduled: tasks });
    expect(await db.job.count({ where: { type: "scheduled-task", status: "DONE" } })).toBe(tasks.length);

    // A second call in the same slot schedules nothing new.
    const again = await runJobsRoute(cronRequest("test-cron-secret"));
    expect(await again.json()).toMatchObject({ claimed: 0, scheduled: [] });
  });
});
