import "server-only";
import type { PoolConfig } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { env, type Env } from "./env";
import { logger } from "./logger";
import { dbQueryDuration } from "./observability/metrics";
import { onShutdown } from "./shutdown";

type PoolEnv = Pick<
  Env,
  "DATABASE_URL" | "DATABASE_POOL_MAX" | "DATABASE_CONNECT_TIMEOUT_MS" | "DATABASE_STATEMENT_TIMEOUT_MS" | "DATABASE_IDLE_TX_TIMEOUT_MS"
>;

/**
 * Pool settings for one process. The pool is bounded (`max` connections per Prisma client), a
 * connection attempt fails instead of hanging, and every session gets `statement_timeout` and
 * `idle_in_transaction_session_timeout`, so one slow query or an abandoned transaction cannot hold
 * a connection (and its locks) forever. A session timeout of 0 is not set (the server/role default
 * applies); a connect timeout of 0 waits indefinitely.
 */
export function databasePoolConfig(e: PoolEnv): PoolConfig {
  return {
    connectionString: e.DATABASE_URL,
    max: e.DATABASE_POOL_MAX,
    connectionTimeoutMillis: e.DATABASE_CONNECT_TIMEOUT_MS,
    statement_timeout: e.DATABASE_STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout: e.DATABASE_IDLE_TX_TIMEOUT_MS,
  };
}

/** A Prisma client over its own pool (the app uses the shared `db`; tests can build one with other limits). */
export function createDbClient(e: PoolEnv = env()) {
  const adapter = new PrismaPg(databasePoolConfig(e), {
    // An idle pooled connection that drops (database restart, failover) emits an error; log it
    // instead of crashing the process. The pool discards that connection and opens a new one.
    onPoolError: (err) => logger.error("db.pool_error", { err }),
  });
  // Query timings feed beehub_db_query_duration_seconds, only when metrics are scraped (the event
  // costs a little per query).
  const timed = env().METRICS_TOKEN !== "";
  const client = new PrismaClient({ adapter, log: timed ? [{ emit: "event" as const, level: "query" as const }] : [] });
  if (timed) client.$on("query", (e) => dbQueryDuration.observe({}, e.duration / 1000));
  return client;
}

const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createDbClient> };

function createSharedClient() {
  const client = createDbClient();
  // Graceful shutdown (src/server/shutdown.ts): close the pool once in-flight work has drained.
  onShutdown(() => client.$disconnect());
  return client;
}

/**
 * Shared Prisma client: one per process. It lives on globalThis in every environment, so the
 * Proxy bundle (src/proxy.ts) and the app bundles share one pool, and hot reloads reuse it.
 */
export const db = globalForPrisma.prisma ?? createSharedClient();

globalForPrisma.prisma = db;

export type Db = typeof db;
/** Either the root client or an interactive transaction client. */
export type Tx = Omit<Db, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;
