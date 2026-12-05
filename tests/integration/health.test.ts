import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { appVersion, checkLiveness, checkReadiness } from "@/server/health";
import { beginShutdown } from "@/server/shutdown";

/** The shutdown state lives on globalThis (src/server/shutdown.ts). */
const shutdownState = () => (globalThis as unknown as { __beehubShutdown: { stopping: boolean } }).__beehubShutdown;

const migration = "99990101000000_health_probe_test";

describe("health probes", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    shutdownState().stopping = false;
    await db.$executeRaw`DELETE FROM "_prisma_migrations" WHERE migration_name = ${migration}`;
  });

  it("liveness never touches the database", async () => {
    const query = vi.spyOn(db, "$queryRaw").mockRejectedValue(new Error("db down"));
    expect(checkLiveness()).toEqual({ status: 200, body: { status: "ok" } });
    expect(query).not.toHaveBeenCalled();
  });

  it("readiness is ok when the database answers and migrations are applied", async () => {
    vi.stubEnv("APP_VERSION", "abc1234");
    expect(await checkReadiness()).toEqual({ status: 200, body: { status: "ok", version: "abc1234" } });
  });

  it("reports the build version only when it is a git sha", () => {
    vi.stubEnv("APP_VERSION", "0123456789abcdef0123456789abcdef01234567");
    expect(appVersion()).toBe("0123456789abcdef0123456789abcdef01234567");
    vi.stubEnv("APP_VERSION", " ABC1234\n");
    expect(appVersion()).toBe("abc1234");
    for (const value of ["", "unknown", "abc12", "v1.2.3", "abc1234; rm -rf /", "g".repeat(7)]) {
      vi.stubEnv("APP_VERSION", value);
      expect(appVersion()).toBe("unknown");
    }
    vi.stubEnv("APP_VERSION", undefined);
    expect(appVersion()).toBe("unknown");
  });

  it("liveness does not expose the version", () => {
    vi.stubEnv("APP_VERSION", "abc1234");
    expect(checkLiveness().body).not.toHaveProperty("version");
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
