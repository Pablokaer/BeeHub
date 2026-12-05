import { afterAll, describe, expect, it } from "vitest";
import { createDbClient, db } from "@/server/db";
import { env } from "@/server/env";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("database session limits", () => {
  // A separate client with tight limits, so the shared one keeps the configured defaults.
  const strict = createDbClient({ ...env(), DATABASE_POOL_MAX: 2, DATABASE_STATEMENT_TIMEOUT_MS: 200, DATABASE_IDLE_TX_TIMEOUT_MS: 300 });
  afterAll(() => strict.$disconnect());

  it("applies the configured timeouts to every pooled session", async () => {
    // pg_settings reports both in milliseconds, like the environment variables.
    const [row] = await db.$queryRaw<{ statement: string; idle: string }[]>`
      SELECT (SELECT setting FROM pg_settings WHERE name = 'statement_timeout') AS statement,
             (SELECT setting FROM pg_settings WHERE name = 'idle_in_transaction_session_timeout') AS idle`;
    expect(row).toEqual({ statement: String(env().DATABASE_STATEMENT_TIMEOUT_MS), idle: String(env().DATABASE_IDLE_TX_TIMEOUT_MS) });
  });

  it("cancels a statement that runs past statement_timeout", async () => {
    await expect(strict.$queryRaw`SELECT pg_sleep(2)`).rejects.toThrow(/statement timeout/i);
    // The pool stays usable afterwards.
    const [row] = await strict.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`;
    expect(row!.ok).toBe(1);
  });

  it("ends a session left idle inside a transaction", async () => {
    await expect(
      strict.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1`;
          await sleep(1_000);
          await tx.$queryRaw`SELECT 1`;
        },
        { timeout: 10_000 },
      ),
    ).rejects.toThrow();
    const [row] = await strict.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`;
    expect(row!.ok).toBe(1);
  });
});
