import { connection, NextResponse } from "next/server";
import { checkLiveness } from "@/server/health";

/** Liveness probe for the container healthcheck: no database access (see `checkLiveness`). */
export async function GET() {
  await connection(); // always evaluated per request, never prerendered
  const { status, body } = checkLiveness();
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
