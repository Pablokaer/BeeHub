import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/server/env";

const config = { APP_URL: "https://beehub.app", ALLOWED_ORIGINS: [] as string[] };
vi.mock("@/server/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/env")>()),
  env: () => config as unknown as Env,
}));

const { assertSameOrigin } = await import("@/server/http");
const { parseEnv } = await import("@/server/env");

const req = (headers: Record<string, string>) => new Request("http://internal:3000/api/uploads", { method: "POST", headers });

describe("assertSameOrigin", () => {
  beforeEach(() => {
    config.APP_URL = "https://beehub.app";
    config.ALLOWED_ORIGINS = [];
  });

  it("accepts the APP_URL origin", () => {
    expect(() => assertSameOrigin(req({ origin: "https://beehub.app", host: "internal:3000" }))).not.toThrow();
  });

  it("rejects a foreign origin even when X-Forwarded-Host is spoofed to match it", () => {
    const spoofed = req({ origin: "https://evil.example", host: "evil.example", "x-forwarded-host": "evil.example" });
    expect(() => assertSameOrigin(spoofed)).toThrow(/Cross-site request blocked/);
  });

  it("rejects a missing, malformed or opaque origin", () => {
    expect(() => assertSameOrigin(req({ host: "beehub.app" }))).toThrow(/Cross-site/);
    expect(() => assertSameOrigin(req({ origin: "not a url" }))).toThrow(/Cross-site/);
    expect(() => assertSameOrigin(req({ origin: "null" }))).toThrow(/Cross-site/);
  });

  it("compares scheme and port, not only the host name", () => {
    expect(() => assertSameOrigin(req({ origin: "http://beehub.app" }))).toThrow(/Cross-site/);
    expect(() => assertSameOrigin(req({ origin: "https://beehub.app:8443" }))).toThrow(/Cross-site/);
  });

  it("accepts the local APP_URL used by dev and e2e", () => {
    config.APP_URL = "http://localhost:3100";
    expect(() => assertSameOrigin(req({ origin: "http://localhost:3100", host: "localhost:3100" }))).not.toThrow();
    expect(() => assertSameOrigin(req({ origin: "http://localhost:3000" }))).toThrow(/Cross-site/);
  });

  it("accepts the configured extra origins (previews)", () => {
    config.ALLOWED_ORIGINS = ["https://pr-7.preview.beehub.app"];
    expect(() => assertSameOrigin(req({ origin: "https://pr-7.preview.beehub.app" }))).not.toThrow();
    expect(() => assertSameOrigin(req({ origin: "https://pr-8.preview.beehub.app" }))).toThrow(/Cross-site/);
  });
});

describe("ALLOWED_ORIGINS parsing", () => {
  const base = { DATABASE_URL: "postgresql://x" } as unknown as NodeJS.ProcessEnv;

  it("defaults to none", () => {
    expect(parseEnv(base).ALLOWED_ORIGINS).toEqual([]);
  });

  it("normalizes a comma-separated list to origins", () => {
    const parsed = parseEnv({ ...base, ALLOWED_ORIGINS: " https://a.example/ , http://localhost:3001/path,," });
    expect(parsed.ALLOWED_ORIGINS).toEqual(["https://a.example", "http://localhost:3001"]);
  });

  it("rejects entries that are not http(s) origins", () => {
    expect(() => parseEnv({ ...base, ALLOWED_ORIGINS: "a.example" })).toThrow(/ALLOWED_ORIGINS/);
    expect(() => parseEnv({ ...base, ALLOWED_ORIGINS: "ftp://a.example" })).toThrow(/ALLOWED_ORIGINS/);
  });
});
