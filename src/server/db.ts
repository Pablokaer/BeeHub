import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { env } from "./env";
import { dbQueryDuration } from "./observability/metrics";

function createClient() {
  const adapter = new PrismaPg({ connectionString: env().DATABASE_URL });
  // Query timings feed beehub_db_query_duration_seconds, only when metrics are scraped (the event
  // costs a little per query).
  const timed = env().METRICS_TOKEN !== "";
  const client = new PrismaClient({ adapter, log: timed ? [{ emit: "event" as const, level: "query" as const }] : [] });
  if (timed) client.$on("query", (e) => dbQueryDuration.observe({}, e.duration / 1000));
  return client;
}

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createClient> };

/**
 * Shared Prisma client: one per process. It lives on globalThis in every environment, so the
 * Proxy bundle (src/proxy.ts) and the app bundles share one pool, and hot reloads reuse it.
 */
export const db = globalForPrisma.prisma ?? createClient();

globalForPrisma.prisma = db;

export type Db = typeof db;
/** Either the root client or an interactive transaction client. */
export type Tx = Omit<Db, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;
