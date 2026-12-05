import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Set before the env module is first read: the client address comes from one trusted proxy hop.
vi.hoisted(() => {
  process.env.TRUSTED_PROXY_HOPS = "1";
});
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/headers")>()),
  headers: async () => new Headers(),
}));

const { db } = await import("@/server/db");
const { env, originOf } = await import("@/server/env");
const { RATE_RULES } = await import("@/server/security/rate-limit");
const { setErrorReporter } = await import("@/server/observability/reporter");
const { POST } = await import("@/app/api/client-errors/route");
const { resetDb } = await import("../helpers");
import type { ErrorReport } from "@/server/observability/reporter";

const post = (ip: string, origin = originOf(env().APP_URL)!) =>
  POST(
    new NextRequest("http://localhost/api/client-errors", {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ kind: "error", name: "TypeError", message: "x is undefined", section: "/feed" }),
    }),
  );

describe("POST /api/client-errors (database rate limit)", () => {
  let reports: ErrorReport[];
  beforeEach(async () => {
    await resetDb();
    reports = [];
    setErrorReporter({ report: (r) => void reports.push(r) });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Another suite in the same worker may have raised the limits.
    vi.stubEnv("RATE_LIMIT_MULTIPLIER", "1");
  });
  afterEach(() => {
    setErrorReporter(null);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => {
    delete process.env.TRUSTED_PROXY_HOPS;
  });

  it("accepts reports up to the per-address limit, then answers 429; other addresses are unaffected", async () => {
    const { limit } = RATE_RULES.clientError;
    for (let i = 0; i < limit; i++) expect((await post("203.0.113.7")).status).toBe(204);
    expect((await post("203.0.113.7")).status).toBe(429);
    expect((await post("198.51.100.4")).status).toBe(204);
    expect(reports).toHaveLength(limit + 1);
    expect(reports[0]).toMatchObject({ source: "client", event: "client.error", tags: { kind: "error", section: "/feed" } });
    // Counters are keyed by a hash of the address, never the address itself.
    const keys = (await db.rateLimit.findMany({ select: { key: true } })).map((r) => r.key);
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).toMatch(/^clientError:[0-9a-f]{32}$/);
      expect(key).not.toContain("203.0.113.7");
    }
  });

  it("refuses a cross-site report without counting it", async () => {
    expect((await post("203.0.113.7", "https://evil.example")).status).toBe(403);
    expect(await db.rateLimit.count()).toBe(0);
    expect(reports).toHaveLength(0);
  });
});
