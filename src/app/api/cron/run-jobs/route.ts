import { NextResponse, type NextRequest } from "next/server";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "@/server/env";
import { drainJobs } from "@/server/jobs/runner";
import { schedulerTick } from "@/server/jobs/scheduler";

/**
 * Fallback for hosts without a worker process, and the only cron entry they need: call it every minute
 * with `Authorization: Bearer $CRON_SECRET`. Each call is one scheduler tick (releases stuck jobs and
 * enqueues the due recurring tasks, src/server/jobs/schedule.ts), then runs a bounded batch of due jobs.
 */
export async function POST(req: NextRequest) {
  const secret = env().CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) {
    return NextResponse.json({ error: { code: "FORBIDDEN", message: "Forbidden" } }, { status: 403 });
  }
  const { reclaimed, scheduled } = await schedulerTick();
  // At most 4 batches of 25 per call, so the request stays well inside a host's time limit.
  const result = await drainJobs({ workerId: `cron-${randomUUID().slice(0, 8)}`, batchSize: 25, maxBatches: 4 });
  return NextResponse.json({ ...result, reclaimed, scheduled });
}
