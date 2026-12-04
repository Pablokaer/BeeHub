import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { checkLiveness, checkReadiness } from "@/server/health";
import { beginShutdown } from "@/server/shutdown";

/** The shutdown state lives on globalThis (src/server/shutdown.ts). */
const shutdownState = () => (globalThis as unknown as { __beehubShutdown: { stopping: boolean } }).__beehubShutdown;

const migration = "99990101000000_health_probe_test";

describe("health probes", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    shutdownState().stopping = false;
    await db.$executeRaw`DELETE FROM "_prisma_migrations" WHERE migration_name = ${migration}`;
  });

  it("liveness never touches the database", async () => {
    const query = vi.spyOn(db, "$queryRaw").mockRejectedValue(new Error("db down"));
    expect(checkLiveness()).toEqual({ status: 200, body: { status: "ok" } });
    expect(query).not.toHaveBeenCalled();
  });

  it("readiness is ok when the database answers and migrations are applied", async () => {
    expect(await checkReadiness()).toEqual({ status: 200, body: { status: "ok" } });
  });

  it("readiness fails when the database is unavailable", async () => {
    vi.spyOn(db, "$queryRaw").mockRejectedValue(new Error("db down"));
    expect(await checkReadiness()).toEqual({ status: 503, body: { status: "error", db: "unavailable" } });
  });

  it("readiness fails while a migration is unfinished", async () => {
    await db.$executeRaw`INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count)
      VALUES (${migration}, 'test', ${migration}, now(), 0)`;
    expect(await checkReadiness()).toEqual({ status: 503, body: { status: "error", migrations: "pending" } });
  });

  it("readiness reports stopping while the server drains, liveness stays ok", async () => {
    beginShutdown();
    expect(await checkReadiness()).toEqual({ status: 503, body: { status: "stopping" } });
    expect(checkLiveness()).toEqual({ status: 200, body: { status: "ok" } });
  });
});
