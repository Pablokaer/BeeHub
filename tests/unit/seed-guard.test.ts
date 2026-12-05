import { describe, expect, it } from "vitest";
import { demoSeedRefusal, isLocalDatabaseUrl } from "../../prisma/seed-guard";

const LOCAL = "postgresql://hub:hub@localhost:5432/collab_hub";

describe("demo seed guard (prisma/seed-guard.ts)", () => {
  it("recognizes local database URLs only", () => {
    expect(isLocalDatabaseUrl(LOCAL)).toBe(true);
    expect(isLocalDatabaseUrl("postgresql://hub:hub@127.0.0.1:5432/x")).toBe(true);
    expect(isLocalDatabaseUrl("postgresql://hub:hub@[::1]:5432/x")).toBe(true);
    expect(isLocalDatabaseUrl("postgresql://hub:hub@db.example.com:5432/x")).toBe(false);
    expect(isLocalDatabaseUrl("postgresql://hub:hub@db:5432/x")).toBe(false);
    expect(isLocalDatabaseUrl("postgresql://hub:hub@localhost.evil.example:5432/x")).toBe(false);
    expect(isLocalDatabaseUrl("not a url")).toBe(false);
    expect(isLocalDatabaseUrl(undefined)).toBe(false);
  });

  it("allows a local development database", () => {
    expect(demoSeedRefusal({ DATABASE_URL: LOCAL, NODE_ENV: "development" })).toBeNull();
    expect(demoSeedRefusal({ DATABASE_URL: LOCAL })).toBeNull();
  });

  it("refuses a remote database, whatever the flags", () => {
    expect(demoSeedRefusal({ DATABASE_URL: "postgresql://u:p@prod.internal:5432/hub" })).toMatch(/local database/);
    expect(demoSeedRefusal({ DATABASE_URL: "postgresql://u:p@prod.internal:5432/hub", NODE_ENV: "production", ALLOW_DEMO_SEED: "1" })).toMatch(/local database/);
    expect(demoSeedRefusal({})).toMatch(/local database/);
  });

  it("refuses NODE_ENV=production unless ALLOW_DEMO_SEED=1 on a local database", () => {
    expect(demoSeedRefusal({ DATABASE_URL: LOCAL, NODE_ENV: "production" })).toMatch(/NODE_ENV=production/);
    expect(demoSeedRefusal({ DATABASE_URL: LOCAL, NODE_ENV: "production", ALLOW_DEMO_SEED: "true" })).toMatch(/NODE_ENV=production/);
    expect(demoSeedRefusal({ DATABASE_URL: LOCAL, NODE_ENV: "production", ALLOW_DEMO_SEED: "1" })).toBeNull();
  });
});
