import { connection, NextResponse } from "next/server";
import { checkReadiness } from "@/server/health";

/** Readiness probe for load balancers and uptime monitors: database + migration state. */
export async function GET() {
  await connection(); // always evaluated per request, never prerendered
  const { status, body } = await checkReadiness();
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
