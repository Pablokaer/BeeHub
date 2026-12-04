import { connection, NextResponse } from "next/server";
import { db } from "@/server/db";
import { isShuttingDown } from "@/server/shutdown";

/** Liveness + database check for load balancers and uptime monitors. */
export async function GET() {
  await connection(); // always evaluated per request, never prerendered
  // Draining after SIGTERM: report unhealthy so load balancers stop routing new requests here.
  if (isShuttingDown()) {
    return NextResponse.json({ status: "stopping" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  try {
    await db.$queryRaw`SELECT 1`;
    return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ status: "error", db: "unreachable" }, { status: 503 });
  }
}
