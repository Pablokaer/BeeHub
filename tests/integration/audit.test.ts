import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { authenticate } from "@/server/auth/service";
import { listAuditLog, listAuditLogNetwork } from "@/server/moderation";
import { createUser, resetDb, withRecentTwoFactor } from "../helpers";

// Outside a request `headers()` throws; a test sets `request` to simulate one.
const scope = vi.hoisted(() => ({ request: null as Record<string, string> | null }));
vi.mock("next/headers", () => ({
  headers: async () => {
    if (!scope.request) throw new Error("`headers` was called outside a request scope");
    return new Headers(scope.request);
  },
}));

const DAY = 86_400_000;
const append = (id: string, data: Record<string, unknown> = {}) =>
  db.auditLog.create({ data: { id, action: "x.test", entityType: "User", entityId: "u1", ip: "1.1.1.1", userAgent: "UA", requestId: "req-00000001", metadata: { emailHash: "h", reason: "r" }, ...data } });

describe("audit log", () => {
  beforeEach(async () => {
    scope.request = null;
    await resetDb();
  });

  it("records the request id and user agent of the current request", async () => {
    scope.request = { "x-request-id": "lb-1234567890", "user-agent": "Mozilla/5.0 Test" };
    await audit({ action: "auth.login", entityType: "User", entityId: "u1", ip: "1.1.1.1" });
    expect(await db.auditLog.findFirstOrThrow()).toMatchObject({ requestId: "lb-1234567890", userAgent: "Mozilla/5.0 Test", ip: "1.1.1.1" });
  });

  it("covers failed logins for unknown accounts with request context and a hashed email", async () => {
    scope.request = { "x-request-id": "lb-abcdefgh", "user-agent": "curl/8" };
    await expect(authenticate("nobody@example.test", "whatever123", { ip: "2.2.2.2" })).rejects.toThrow(/Incorrect/);
    const entry = await db.auditLog.findFirstOrThrow({ where: { action: "auth.login_failed" } });
    expect(entry).toMatchObject({ actorId: null, requestId: "lb-abcdefgh", userAgent: "curl/8", ip: "2.2.2.2" });
    expect(JSON.stringify(entry)).not.toContain("nobody");
  });

  it("drops malformed request ids, caps the user agent and leaves both empty outside a request", async () => {
    scope.request = { "x-request-id": 'bad id "forged"', "user-agent": "a".repeat(500) };
    await audit({ action: "a.one", entityType: "User" });
    scope.request = null;
    await audit({ action: "a.two", entityType: "User" });
    await audit({ action: "a.three", entityType: "User", requestId: "job-12345678", userAgent: "worker" });
    const rows = await db.auditLog.findMany({ orderBy: { action: "asc" }, select: { action: true, requestId: true, userAgent: true } });
    expect(rows).toEqual([
      { action: "a.one", requestId: null, userAgent: "a".repeat(300) },
      { action: "a.three", requestId: "job-12345678", userAgent: "worker" },
      { action: "a.two", requestId: null, userAgent: null },
    ]);
  });

  it("rejects changes to an entry", async () => {
    await append("a1");
    for (const data of [
      { action: "x.other" },
      { entityId: "u2" },
      { requestId: "req-99999999" },
      { createdAt: new Date(0) },
      { ip: "9.9.9.9" },
      { userAgent: "Other" },
      { metadata: { emailHash: "h", reason: "changed" } },
      { metadata: { emailHash: "h", reason: "r", added: true } },
    ]) {
      await expect(db.auditLog.update({ where: { id: "a1" }, data })).rejects.toThrow(/append-only/);
    }
    await expect(db.$executeRaw`UPDATE "AuditLog" SET "actorId" = 'someone' WHERE id = 'a1'`).rejects.toThrow(/append-only/);
    expect(await db.auditLog.findUniqueOrThrow({ where: { id: "a1" } })).toMatchObject({ action: "x.test", ip: "1.1.1.1", metadata: { emailHash: "h", reason: "r" } });
  });

  it("allows redaction: clearing the IP, user agent and metadata keys, and the actor when the account is removed", async () => {
    const u = await createUser();
    await append("a1", { actorId: u.id });
    await db.$executeRaw`UPDATE "AuditLog" SET ip = NULL, "userAgent" = NULL, metadata = metadata - 'emailHash' WHERE id = 'a1'`;
    await db.user.delete({ where: { id: u.id } });
    expect(await db.auditLog.findUniqueOrThrow({ where: { id: "a1" } })).toMatchObject({
      actorId: null,
      ip: null,
      userAgent: null,
      requestId: "req-00000001",
      action: "x.test",
      metadata: { reason: "r" },
    });
  });

  it("deletes only entries older than 180 days", async () => {
    await append("recent", { createdAt: new Date(Date.now() - 179 * DAY) });
    await append("old", { createdAt: new Date(Date.now() - 181 * DAY) });
    await expect(db.auditLog.delete({ where: { id: "recent" } })).rejects.toThrow(/append-only/);
    await expect(db.auditLog.deleteMany()).rejects.toThrow(/append-only/);
    expect(await db.auditLog.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 180 * DAY) } } })).toEqual({ count: 1 });
    expect((await db.auditLog.findMany({ select: { id: true } })).map((r) => r.id)).toEqual(["recent"]);
  });
});

describe("audit log access by role", () => {
  beforeEach(async () => {
    scope.request = null;
    await resetDb();
  });

  it("never gives a moderator IP addresses, user agents or metadata", async () => {
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    await append("a1");
    const rows = await listAuditLog(mod);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r).not.toHaveProperty("ip");
      expect(r).not.toHaveProperty("userAgent");
      expect(r).not.toHaveProperty("metadata");
    }
    const json = JSON.stringify(rows);
    expect(json).not.toContain("1.1.1.1");
    expect(json).not.toContain("10.0."); // the signup entries' IPs
    expect(json).not.toContain("emailHash");
    expect(rows.find((r) => r.id === "a1")).toMatchObject({ action: "x.test", entityType: "User", entityId: "u1" });
  });

  it("keeps the network view from moderators, members and admins without a recent second factor, and writes no entry for refused calls", async () => {
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const staleAdmin = await createUser({ role: "ADMIN" });
    await expect(listAuditLogNetwork(staleAdmin)).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    const member = await createUser();
    await expect(listAuditLogNetwork(mod)).rejects.toThrow();
    await expect(listAuditLogNetwork(member)).rejects.toThrow();
    await expect(listAuditLog(member)).rejects.toThrow();
    expect(await db.auditLog.count({ where: { action: "audit_log.personal_data_viewed" } })).toBe(0);
  });

  it("shows an admin the IP addresses and records the access", async () => {
    const admin = withRecentTwoFactor(await createUser({ role: "ADMIN" }));
    await append("a1");
    scope.request = { "x-request-id": "lb-reveal-0001", "user-agent": "AdminBrowser/1" };
    const rows = await listAuditLogNetwork(admin, 50, { ip: "3.3.3.3" });
    expect(rows.find((r) => r.id === "a1")).toMatchObject({ ip: "1.1.1.1", userAgent: "UA" });
    for (const r of rows) {
      expect(r).not.toHaveProperty("metadata");
      expect(r).not.toHaveProperty("requestId");
    }
    const access = await db.auditLog.findFirstOrThrow({ where: { action: "audit_log.personal_data_viewed" } });
    expect(access).toMatchObject({ actorId: admin.id, entityType: "AuditLog", ip: "3.3.3.3", requestId: "lb-reveal-0001", userAgent: "AdminBrowser/1", metadata: { count: rows.length } });
  });
});
