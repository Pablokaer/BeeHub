import "server-only";
import { db } from "../db";
import { jobCountsByStatus } from "../jobs/runner";
import { scheduledTasksOverview } from "../jobs/scheduler";
import type { GaugeSample } from "./metrics";

/**
 * Gauges read from the database at scrape time, so they cover every worker process (which has no
 * metrics endpoint of its own): jobs by status, how late the oldest due job is (queue lag), and each
 * scheduled task's last success.
 */
export async function queueGauges(now = new Date()): Promise<GaugeSample[]> {
  const counts = await jobCountsByStatus();
  const [oldest] = await db.$queryRaw<{ runAt: Date | null }[]>`
    SELECT min("runAt") AS "runAt" FROM "Job" WHERE status IN ('PENDING', 'FAILED') AND "runAt" <= ${now}`;
  const tasks = await scheduledTasksOverview();
  return [
    { name: "beehub_jobs", help: "Jobs in the queue by status.", samples: Object.entries(counts).map(([status, value]) => ({ labels: { status }, value })) },
    {
      name: "beehub_jobs_oldest_due_seconds",
      help: "How long the oldest due job has been waiting (0 when none is due).",
      samples: [{ labels: {}, value: oldest?.runAt ? Math.max(0, (now.getTime() - oldest.runAt.getTime()) / 1000) : 0 }],
    },
    {
      name: "beehub_scheduled_task_last_success_timestamp_seconds",
      help: "Unix time of each scheduled task's last successful run (0 when none in the DONE-job retention window).",
      samples: tasks.map((t) => ({ labels: { task: t.name }, value: t.lastSuccessAt ? Math.floor(t.lastSuccessAt.getTime() / 1000) : 0 })),
    },
    {
      name: "beehub_scheduled_task_interval_seconds",
      help: "Each scheduled task's interval.",
      samples: tasks.map((t) => ({ labels: { task: t.name }, value: t.everyMs / 1000 })),
    },
  ];
}
