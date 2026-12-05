import { describe, expect, it } from "vitest";
import { databasePoolConfig } from "@/server/db";
import { parseEnv } from "@/server/env";

const env = (extra: Record<string, string> = {}) =>
  parseEnv({ DATABASE_URL: "postgresql://x", NODE_ENV: "development", ...extra } as unknown as NodeJS.ProcessEnv);

describe("database pool configuration", () => {
  it("is bounded and sets server-side timeouts by default", () => {
    expect(databasePoolConfig(env())).toEqual({
      connectionString: "postgresql://x",
      max: 10,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 15_000,
      idle_in_transaction_session_timeout: 10_000,
    });
  });

  it("reads every limit from the environment", () => {
    const config = databasePoolConfig(
      env({ DATABASE_POOL_MAX: "4", DATABASE_CONNECT_TIMEOUT_MS: "2000", DATABASE_STATEMENT_TIMEOUT_MS: "0", DATABASE_IDLE_TX_TIMEOUT_MS: "30000" }),
    );
    expect(config).toMatchObject({ max: 4, connectionTimeoutMillis: 2000, statement_timeout: 0, idle_in_transaction_session_timeout: 30_000 });
  });

  it.each([
    ["DATABASE_POOL_MAX", "0"],
    ["DATABASE_POOL_MAX", "101"],
    ["DATABASE_STATEMENT_TIMEOUT_MS", "-1"],
    ["DATABASE_IDLE_TX_TIMEOUT_MS", "soon"],
  ])("rejects %s=%s", (key, value) => {
    expect(() => env({ [key]: value })).toThrow(new RegExp(key));
  });
});
