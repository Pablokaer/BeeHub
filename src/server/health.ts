import "server-only";
import { db } from "./db";
import { isShuttingDown } from "./shutdown";

/** Body and status code of a health probe; the route handlers turn it into a `no-store` JSON response. */
export type HealthResult = { status: 200 | 503; body: Record<string, string> };

/**
 * The build's git sha, baked into the image (Dockerfile `ARG GIT_SHA` -> `ENV APP_VERSION`). The deploy
 * smoke check compares it with the sha it just deployed. Only a 7 to 40 character hex sha is echoed, so a
 * misconfigured value can never leak anything else; otherwise (local runs, `next dev`) it is `unknown`.
 */
export function appVersion(): string {
  const version = process.env.APP_VERSION?.trim().toLowerCase() ?? "";
  return /^[0-9a-f]{7,40}$/.test(version) ? version : "unknown";
}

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
 * While the server drains after SIGTERM (src/server/shutdown.ts) it answers 503 `stopping`, so load
 * balancers stop routing new requests here; liveness stays 200 so the drain is not cut short.
 * A ready answer carries the build `version` (see appVersion) for the post-deploy smoke check.
 */
export async function checkReadiness(): Promise<HealthResult> {
  if (isShuttingDown()) return { status: 503, body: { status: "stopping" } };
  try {
    const [row] = await db.$queryRaw<{ pending: number }[]>`
      SELECT count(*)::int AS pending FROM "_prisma_migrations"
      WHERE finished_at IS NULL AND rolled_back_at IS NULL`;
    if ((row?.pending ?? 0) > 0) return { status: 503, body: { status: "error", migrations: "pending" } };
    return { status: 200, body: { status: "ok", version: appVersion() } };
  } catch {
    // Connection failure, query error or a missing `_prisma_migrations` table (never migrated).
    return { status: 503, body: { status: "error", db: "unavailable" } };
  }
}
