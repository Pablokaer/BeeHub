import { NextResponse, type NextRequest } from "next/server";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "@/server/env";
import { drainJobs, purgeDoneJobs, reclaimStuckJobs } from "@/server/jobs/runner";

/**
 * Fallback for hosts without a worker process: runs a bounded batch of due background jobs.
 * Scheduler hook (e.g. every minute): POST with `Authorization: Bearer $CRON_SECRET`.
 */
export async function POST(req: NextRequest) {
  const secret = env().CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) {
    return NextResponse.json({ error: { code: "FORBIDDEN", message: "Forbidden" } }, { status: 403 });
  }
  const { reclaimed } = await reclaimStuckJobs();
  // At most 4 batches of 25 per call, so the request stays well inside a host's time limit.
  const result = await drainJobs({ workerId: `cron-${randomUUID().slice(0, 8)}`, batchSize: 25, maxBatches: 4 });
  const { purged } = await purgeDoneJobs();
  return NextResponse.json({ ...result, reclaimed, purged });
}
