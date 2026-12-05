import { connection, NextResponse } from "next/server";
import { databaseReachable } from "@/server/health";

/** Liveness + database check for load balancers and uptime monitors. */
export async function GET() {
  await connection(); // always evaluated per request, never prerendered
  if (await databaseReachable()) return NextResponse.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
  return NextResponse.json({ status: "error", db: "unreachable" }, { status: 503 });
}
