import { afterEach, describe, expect, it, vi } from "vitest";
import { isDeniedKey, redactFields, scrubError, scrubText } from "@/server/security/log-redact";
import { logger } from "@/server/logger";

describe("log redaction: keys", () => {
  it("denies addresses, IPs, credentials and message bodies", () => {
    for (const k of ["email", "newEmail", "ip", "IP", "ipAddress", "user_agent", "password", "smtpPassword", "resetToken", "access_token", "secret", "cookie", "Authorization", "apiKey", "sessionId", "body", "content", "text", "html", "subject", "headers", "note", "details", "description", "comment", "address", "title", "name", "displayName", "username", "handle", "phoneNumber", "clientIp", "realIp", "x-forwarded-for", "forwardedFor", "code", "codes", "otp", "recoveryCodes", "recovery_code", "totpSecret", "otpauthUri", "TWO_FACTOR_ENCRYPTION_KEY"]) {
      expect(isDeniedKey(k), k).toBe(true);
    }
  });

  it("keeps ids, hashes and operational fields", () => {
    for (const k of ["emailHash", "tokenDigest", "jobId", "outboxId", "action", "entityType", "kind", "task", "ms", "message", "error", "count", "membership", "tip", "reportId"]) {
      expect(isDeniedKey(k), k).toBe(false);
    }
  });
});

describe("log redaction: text", () => {
  it("strips emails, URLs, token parameters, bearer tokens and JWTs", () => {
    expect(scrubText("mail to ana@example.org failed")).toBe("mail to [address] failed");
    expect(scrubText("see https://x.test/reset?token=abc")).toBe("see [url]");
    expect(scrubText("password=hunter2 next")).toBe("password=[redacted] next");
    expect(scrubText("Authorization: Bearer abcdefghijklmnop")).toBe("Authorization: Bearer [redacted]");
    expect(scrubText("/verify?e=ana%40example.org&x=1")).toBe("/verify?e=[address]&x=1");
    expect(scrubText("ana.b%2Bc%40mail.example.org")).toBe("[address]");
    expect(scrubText("cb code=abc123&sig=deadbeef key=k1 state=ok")).toBe("cb code=[redacted]&sig=[redacted] key=[redacted] state=ok");
    expect(scrubText("otpauth://totp/BeeHub:ana?secret=JBSWY3DPEHPK3PXP&issuer=BeeHub")).not.toContain("JBSWY3DPEHPK3PXP");
    expect(scrubText("got eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig_part here")).toBe("got [jwt] here");
  });

  it("strips public IPv4 and IPv6 addresses but keeps infrastructure ones", () => {
    expect(scrubText("from 203.0.113.9 via 10.0.0.2")).toBe("from [ip] via 10.0.0.2");
    expect(scrubText("connect ECONNREFUSED 127.0.0.1:5434")).toBe("connect ECONNREFUSED 127.0.0.1:5434");
    expect(scrubText("client 2001:db8:85a3::8a2e:370:7334 and ::ffff:198.51.100.7")).toBe("client [ip] and [ip]");
    expect(scrubText("listening on ::1")).toBe("listening on ::1");
  });

  it("keeps clock times, stack positions and scoped package paths", () => {
    const frame = "at run (/app/node_modules/@prisma/client/runtime/library.js:123:45) 2026-12-04T12:34:56.789Z";
    expect(scrubText(frame)).toBe(frame);
  });
});

describe("log redaction: errors and fields", () => {
  it("keeps a scrubbed name, code, message and stack", () => {
    const err = Object.assign(new Error("duplicate key for ana@example.org from 203.0.113.9"), { code: "P2002", meta: { target: ["email"] } });
    const out = scrubError(err);
    expect(out).toMatchObject({ name: "Error", code: "P2002", message: "duplicate key for [address] from [ip]" });
    expect(out.stack).toContain("log-redact.test.ts");
    expect(out.stack).not.toContain("ana@example.org");
    expect(out).not.toHaveProperty("meta");
    const deep = new Error("deep");
    deep.stack = `Error: deep\n${"    at frame (/app/x.js:1:1)\n".repeat(500)}`;
    expect(scrubError(deep).stack!.length).toBeLessThanOrEqual(2048);
    expect(scrubError("boom ana@example.org")).toEqual({ name: "NonError", message: "boom [address]" });
  });

  it("redacts a moderator's note in audit metadata", () => {
    expect(redactFields({ action: "moderation.remove", metadata: { reportId: "r1", note: "spam from Ana Silva, call 555-0100" } })).toEqual({
      action: "moderation.remove",
      metadata: { reportId: "r1", note: "[redacted]" },
    });
  });

  it("logs a value shared by two branches in both, and marks only real cycles", () => {
    const shared = { id: "s1" };
    expect(redactFields({ a: shared, b: [shared, shared] })).toEqual({ a: { id: "s1" }, b: [{ id: "s1" }, { id: "s1" }] });
  });

  it("redacts denied keys at any depth and scrubs every string", () => {
    const circular: Record<string, unknown> = { id: "c1" };
    circular.self = circular;
    const out = redactFields({
      action: "auth.login",
      ip: "203.0.113.9",
      metadata: { email: "ana@example.org", reason: "contact ana@example.org", tags: [{ token: "t" }, "x"], nested: circular },
      when: null,
      ok: true,
      err: new Error("boom"),
    });
    expect(out).toMatchObject({
      action: "auth.login",
      ip: "[redacted]",
      metadata: { email: "[redacted]", reason: "contact [address]", tags: [{ token: "[redacted]" }, "x"], nested: { id: "c1", self: "[circular]" } },
      when: null,
      ok: true,
      err: { name: "Error", message: "boom" },
    });
  });
});

describe("logger", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("writes redacted lines, with error details", () => {
    vi.stubEnv("LOG_LEVEL", "info");
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((l: string) => void lines.push(l));
    vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(l));
    logger.info("audit", { action: "auth.login", actorId: "u1", ip: "203.0.113.9", metadata: { email: "ana@example.org" } });
    logger.error("api.unhandled", { err: new Error("query failed for ana@example.org") });
    const [audit, failure] = lines.map((l) => JSON.parse(l));
    expect(audit).toMatchObject({ level: "info", event: "audit", action: "auth.login", actorId: "u1", ip: "[redacted]", metadata: { email: "[redacted]" } });
    expect(failure.err).toMatchObject({ name: "Error", message: "query failed for [address]" });
    expect(typeof failure.err.stack).toBe("string");
    expect(lines.join("\n")).not.toMatch(/ana@example\.org|203\.0\.113\.9/);
  });
});
