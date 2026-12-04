import "server-only";
import { db } from "./db";

/** Body and status code of a health probe; the route handlers turn it into a `no-store` JSON response. */
export type HealthResult = { status: 200 | 503; body: Record<string, string> };

/**
 * Liveness: the process is up and serving requests. Deliberately touches no dependency, so a
 * database outage never makes the platform restart a healthy container.
 */
export function checkLiveness(): HealthResult {
  return { status: 200, body: { status: "ok" } };
}

/**
 * Readiness: this instance can serve real traffic. The database must answer and no migration may be
 * unfinished (failed, or `prisma migrate deploy` still running). Load balancers route on this.
 */
export async function checkReadiness(): Promise<HealthResult> {
  try {
    const [{ pending }] = await db.$queryRaw<{ pending: number }[]>`
      SELECT count(*)::int AS pending FROM "_prisma_migrations"
      WHERE finished_at IS NULL AND rolled_back_at IS NULL`;
    if (pending > 0) return { status: 503, body: { status: "error", migrations: "pending" } };
    return { status: 200, body: { status: "ok" } };
  } catch {
    // Connection failure, query error or a missing `_prisma_migrations` table (never migrated).
    return { status: 503, body: { status: "error", db: "unavailable" } };
  }
}
