import { describe, expect, it } from "vitest";
import { mailFromAddress, parseEnv } from "@/server/env";

const base = { DATABASE_URL: "postgresql://x", NODE_ENV: "production", TRUSTED_PROXY_HOPS: "0", TWO_FACTOR_ENCRYPTION_KEY: "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0" } as unknown as NodeJS.ProcessEnv;
/** A generated-looking HMAC key (built, not written out, so it is obviously a test value). */
const UNSUB = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 29 + 3) % 256)).toString("base64");
const real = { SMTP_URL: "smtps://u:p@smtp.provider.net:465", MAIL_FROM: "BeeHub <no-reply@mail.beehub.app>", UNSUBSCRIBE_SECRET: UNSUB, SUPPORT_EMAIL: "support@beehub.app" };
const make = (extra: Record<string, string>) => ({ ...base, ...extra }) as NodeJS.ProcessEnv;

describe("production mail configuration", () => {
  it("accepts a real SMTP_URL and MAIL_FROM", () => {
    expect(parseEnv(make(real)).SMTP_URL).toBe(real.SMTP_URL);
  });
  it("requires SMTP_URL", () => {
    expect(() => parseEnv(make({ ...real, SMTP_URL: "" }))).toThrow(/SMTP_URL must be set/);
    expect(() => parseEnv(make({ MAIL_FROM: real.MAIL_FROM }))).toThrow(/SMTP_URL must be set/);
  });
  it.each(["BeeHub <no-reply@collabhub.local>", "Collab Hub <no-reply@example.com>", "a@mail.example.org", "not an address", "a@host.test"])(
    "rejects the placeholder or invalid MAIL_FROM %s",
    (from) => expect(() => parseEnv(make({ ...real, MAIL_FROM: from }))).toThrow(/MAIL_FROM/),
  );
  it("rejects the default MAIL_FROM when unset", () => {
    expect(() => parseEnv(make({ SMTP_URL: real.SMTP_URL }))).toThrow(/MAIL_FROM/);
  });
  it("allows the explicit MAIL_TRANSPORT=log opt-out without SMTP", () => {
    expect(parseEnv(make({ MAIL_TRANSPORT: "log" })).MAIL_TRANSPORT).toBe("log");
  });
  it("refuses MAIL_STORE_BODIES (live links at rest) in production", () => {
    expect(() => parseEnv(make({ ...real, MAIL_STORE_BODIES: "true" }))).toThrow(/MAIL_STORE_BODIES/);
    expect(parseEnv(make(real)).MAIL_STORE_BODIES).toBe(false);
  });
  it("leaves MAIL_STORE_BODIES off by default and allows it in development", () => {
    const dev = { DATABASE_URL: "postgresql://x", NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv;
    expect(parseEnv(dev).MAIL_STORE_BODIES).toBe(false);
    expect(parseEnv({ ...dev, MAIL_STORE_BODIES: "true" }).MAIL_STORE_BODIES).toBe(true);
  });
  it("requires UNSUBSCRIBE_SECRET for one-click unsubscribe links, and refuses a weak one", () => {
    expect(() => parseEnv(make({ ...real, UNSUBSCRIBE_SECRET: "" }))).toThrow(/UNSUBSCRIBE_SECRET must be set/);
    expect(() => parseEnv(make({ ...real, UNSUBSCRIBE_SECRET: "change-me" }))).toThrow(/UNSUBSCRIBE_SECRET is a placeholder/);
    expect(() => parseEnv(make({ ...real, UNSUBSCRIBE_SECRET: "Zk4q9Lm2Wp7" }))).toThrow(/UNSUBSCRIBE_SECRET must be at least 32/);
    expect(parseEnv(make({ MAIL_TRANSPORT: "log" })).UNSUBSCRIBE_SECRET).toBe("");
  });
  it("requires a real SUPPORT_EMAIL", () => {
    expect(parseEnv(make(real)).SUPPORT_EMAIL).toBe("support@beehub.app");
    expect(() => parseEnv(make({ ...real, SUPPORT_EMAIL: "" }))).toThrow(/SUPPORT_EMAIL must be set in production/);
    expect(() => parseEnv(make({ ...real, SUPPORT_EMAIL: "support@collabhub.local" }))).toThrow(/SUPPORT_EMAIL must be set in production/);
    expect(() => parseEnv(make({ ...real, SUPPORT_EMAIL: "not an address" }))).toThrow(/SUPPORT_EMAIL must be an email address/);
    expect(parseEnv(make({ MAIL_TRANSPORT: "log" })).SUPPORT_EMAIL).toBe("support@collabhub.local");
  });
  it("is exempt during next build", () => {
    expect(() => parseEnv(make({ NEXT_PHASE: "phase-production-build" }))).not.toThrow();
  });
  it("does not apply outside production", () => {
    expect(() => parseEnv({ DATABASE_URL: "postgresql://x", NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv)).not.toThrow();
  });
  it("extracts the sender address", () => {
    expect(mailFromAddress("A B <a@b.co>")).toBe("a@b.co");
    expect(mailFromAddress("a@b.co")).toBe("a@b.co");
    expect(mailFromAddress("nonsense")).toBeNull();
  });
});

describe("audit log retention", () => {
  const dev = (extra: Record<string, string> = {}) => ({ DATABASE_URL: "postgresql://x", NODE_ENV: "development", ...extra }) as unknown as NodeJS.ProcessEnv;
  it("defaults to 365 days and accepts 0 (forever) or at least 183 days", () => {
    expect(parseEnv(dev()).AUDIT_LOG_RETENTION_DAYS).toBe(365);
    expect(parseEnv(dev({ AUDIT_LOG_RETENTION_DAYS: "0" })).AUDIT_LOG_RETENTION_DAYS).toBe(0);
    expect(parseEnv(dev({ AUDIT_LOG_RETENTION_DAYS: "183" })).AUDIT_LOG_RETENTION_DAYS).toBe(183);
    expect(parseEnv(dev({ AUDIT_LOG_RETENTION_DAYS: "3650" })).AUDIT_LOG_RETENTION_DAYS).toBe(3650);
  });
  it("treats an empty value as unset", () => {
    expect(parseEnv(dev({ AUDIT_LOG_RETENTION_DAYS: "" })).AUDIT_LOG_RETENTION_DAYS).toBe(365);
    expect(parseEnv(dev({ AUDIT_LOG_RETENTION_DAYS: "  " })).AUDIT_LOG_RETENTION_DAYS).toBe(365);
  });
  it("rejects periods below the 6-month legal floor for access logs", () => {
    for (const v of ["1", "90", "182", "-1", "3651"]) expect(() => parseEnv(dev({ AUDIT_LOG_RETENTION_DAYS: v }))).toThrow(/AUDIT_LOG_RETENTION_DAYS/);
  });
});
