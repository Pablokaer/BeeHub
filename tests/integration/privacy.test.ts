import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  acceptCurrentTerms,
  authenticate,
  cancelAccountDeletion,
  createSession,
  eraseAccount,
  eraseDueAccounts,
  needsTermsAcceptance,
  requestAccountDeletion,
  viewerFromSessionToken,
} from "@/server/auth/service";
import { AUDIT_LOG_IP_RETENTION_DAYS, RESOLVED_REPORT_RETENTION_DAYS, clearAuditLogIps, purgeAuditLog, purgeResolvedReports } from "@/server/retention";
import { purgeExpiredAuth } from "@/server/auth/purge";
import { getPublicProfile } from "@/server/profiles";
import { setUserSuspended } from "@/server/moderation";
import { MINIMUM_AGE, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal";
import { createUser, drainJobs, resetDb, withRecentTwoFactor } from "../helpers";

const DAY = 86_400_000;
const PASSWORD = "correct horse battery";

/** The restore link from the account's deletion email (sent by the `send-email` job). */
async function restoreToken(userId: string) {
  await drainJobs();
  const mail = await db.emailOutbox.findFirstOrThrow({ where: { userId, kind: "account-deletion" }, orderBy: { createdAt: "desc" } });
  const m = mail.text.match(/\/restore-account\?token=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("no restore link in the deletion email");
  return { token: decodeURIComponent(m[1]!), mail };
}

describe("terms acceptance records", () => {
  beforeEach(resetDb);

  it("records the current versions at sign-up", async () => {
    const before = Date.now();
    const u = await createUser();
    const row = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row).toMatchObject({ termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION });
    expect(row.termsAcceptedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row.privacyAcceptedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    // The age attestation is recorded with the acceptance, with the minimum age it was given for.
    expect(row.ageConfirmedAt).toEqual(row.termsAcceptedAt);
    expect(row.ageConfirmedMinimum).toBe(MINIMUM_AGE);
    expect(await needsTermsAcceptance(u.id)).toBe(false);
  });

  it("asks for re-acceptance after a version change and records it", async () => {
    const u = await createUser();
    await db.user.update({ where: { id: u.id }, data: { termsVersion: "2020-01-01", privacyVersion: null, privacyAcceptedAt: null } });
    expect(await needsTermsAcceptance(u.id)).toBe(true);
    await acceptCurrentTerms(u);
    expect(await needsTermsAcceptance(u.id)).toBe(false);
    const row = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row).toMatchObject({ termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION });
    expect(row.privacyAcceptedAt).not.toBeNull();
    const entry = await db.auditLog.findFirstOrThrow({ where: { action: "auth.terms_accepted", entityId: u.id } });
    expect(entry.metadata).toEqual({ termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION });
  });
});

describe("account deletion grace period", () => {
  beforeEach(resetDb);

  it("deactivates the account, signs it out and schedules the erasure", async () => {
    const u = await createUser({ username: "gina" });
    const session = await createSession(u.id);
    const now = new Date();
    const { scheduledFor } = await requestAccountDeletion(u, PASSWORD, now);
    expect(scheduledFor.getTime()).toBe(now.getTime() + 14 * DAY);
    const row = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row).toMatchObject({ status: "DEACTIVATED", deletionScheduledFor: scheduledFor, email: u.email });
    expect(await viewerFromSessionToken(session.token)).toBeNull();
    expect(await getPublicProfile(null, "gina")).toBeNull();
    // Nothing is erased yet.
    expect(await db.profile.count({ where: { userId: u.id } })).toBe(1);
    expect(await eraseDueAccounts(new Date(scheduledFor.getTime() - 1))).toEqual({ erased: 0 });
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).status).toBe("DEACTIVATED");
  });

  it("rejects a wrong password", async () => {
    const u = await createUser();
    await expect(requestAccountDeletion(u, "wrong password")).rejects.toMatchObject({ fieldErrors: { currentPassword: expect.any(String) } });
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).deletionScheduledFor).toBeNull();
  });

  it("emails a restore link that keeps the account, once", async () => {
    const u = await createUser({ username: "hugo" });
    const { scheduledFor } = await requestAccountDeletion(u, PASSWORD);
    const { token, mail } = await restoreToken(u.id);
    expect(mail.to).toBe(u.email);
    expect(mail.status).toBe("LOGGED");
    const stored = await db.authToken.findFirstOrThrow({ where: { userId: u.id, type: "ACCOUNT_RESTORE" } });
    expect(stored.expiresAt).toEqual(scheduledFor);

    await cancelAccountDeletion(token);
    const row = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row).toMatchObject({ status: "ACTIVE", deletionScheduledFor: null });
    expect(await getPublicProfile(null, "hugo")).not.toBeNull();
    await expect(cancelAccountDeletion(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await eraseDueAccounts(new Date(scheduledFor.getTime() + DAY))).toEqual({ erased: 0 });
    expect(await db.auditLog.count({ where: { action: "auth.deletion_cancelled", entityId: u.id } })).toBe(1);
  });

  it("keeps the account when the member signs in during the grace period", async () => {
    const u = await createUser();
    const { scheduledFor } = await requestAccountDeletion(u, PASSWORD);
    const { token } = await restoreToken(u.id);
    await authenticate(u.email, PASSWORD, { ip: "4.4.4.4" });
    const row = await db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row).toMatchObject({ status: "ACTIVE", deletionScheduledFor: null });
    // The emailed link is void once the deletion is cancelled.
    await expect(cancelAccountDeletion(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await eraseDueAccounts(new Date(scheduledFor.getTime() + DAY))).toEqual({ erased: 0 });
  });

  it("cancels the unsent deletion email when the deletion is cancelled first", async () => {
    const u = await createUser();
    await requestAccountDeletion(u, PASSWORD);
    await authenticate(u.email, PASSWORD, { ip: "4.4.4.5" });
    await drainJobs();
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { userId: u.id, kind: "account-deletion" } });
    expect(mail.status).toBe("CANCELLED");
    expect(await db.authToken.count({ where: { userId: u.id, type: "ACCOUNT_RESTORE" } })).toBe(0);
  });

  it("erases the account after the grace period; the restore link no longer works", async () => {
    const u = await createUser({ username: "ines" });
    await db.post.create({ data: { authorId: u.id, body: "hello" } });
    const { scheduledFor } = await requestAccountDeletion(u, PASSWORD);
    const { token } = await restoreToken(u.id);
    expect(await eraseDueAccounts(new Date(scheduledFor.getTime() + 1))).toEqual({ erased: 1 });

    const row = await db.user.findUniqueOrThrow({ where: { id: u.id }, include: { profile: true } });
    expect(row).toMatchObject({ status: "DELETED", passwordHash: null, deletionScheduledFor: null, termsVersion: null, privacyVersion: null, ageConfirmedAt: null, ageConfirmedMinimum: null, profile: null });
    expect(row.email).not.toContain("ines");
    expect(await db.post.count({ where: { authorId: u.id } })).toBe(0);
    expect(await db.handle.findUnique({ where: { handle: "ines" } })).toBeNull();
    await expect(cancelAccountDeletion(token)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(authenticate(u.email, PASSWORD, { ip: "4.4.4.6" })).rejects.toMatchObject({ code: "VALIDATION" });
    // Idempotent: a later run has nothing to do.
    expect(await eraseDueAccounts(new Date(scheduledFor.getTime() + DAY))).toEqual({ erased: 0 });
    expect(await db.auditLog.count({ where: { action: "auth.account_deleted", entityId: u.id } })).toBe(1);
  });

  it("does not erase an account whose deletion was cancelled after it was picked", async () => {
    const u = await createUser();
    const { scheduledFor } = await requestAccountDeletion(u, PASSWORD);
    await authenticate(u.email, PASSWORD, { ip: "4.4.4.7" });
    expect(await eraseAccount(u.id, new Date(scheduledFor.getTime() + 1))).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).status).toBe("ACTIVE");
  });

  it("never erases accounts without a pending deletion", async () => {
    const u = await createUser();
    expect(await eraseDueAccounts(new Date(Date.now() + 365 * DAY))).toEqual({ erased: 0 });
    expect(await eraseAccount(u.id)).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).status).toBe("ACTIVE");
  });

  it("keeps the account when the member signs in after the scheduled time but before the erasure ran", async () => {
    const u = await createUser();
    // Scheduled 14 days after a request made 15 days ago: due, but the task has not run yet.
    const { scheduledFor } = await requestAccountDeletion(u, PASSWORD, new Date(Date.now() - 15 * DAY));
    expect(scheduledFor.getTime()).toBeLessThan(Date.now());
    await authenticate(u.email, PASSWORD, { ip: "4.4.4.10" });
    expect(await db.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ status: "ACTIVE", deletionScheduledFor: null });
    expect(await eraseDueAccounts()).toEqual({ erased: 0 });
  });

  it("emails the member when a sign-in cancels their deletion", async () => {
    const u = await createUser();
    await requestAccountDeletion(u, PASSWORD);
    await authenticate(u.email, PASSWORD, { ip: "4.4.4.8" });
    await drainJobs();
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { userId: u.id, kind: "deletion-cancelled" } });
    expect(mail).toMatchObject({ to: u.email, status: "LOGGED" });
    expect(mail.text).toContain("/forgot-password");
    // A plain sign-in sends nothing.
    await authenticate(u.email, PASSWORD, { ip: "4.4.4.9" });
    expect(await db.emailOutbox.count({ where: { userId: u.id, kind: "deletion-cancelled" } })).toBe(1);
  });

  it("returns an unsuspended account with a pending deletion to DEACTIVATED", async () => {
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const u = await createUser();
    await requestAccountDeletion(u, PASSWORD);
    await setUserSuspended(mod, u.id, true);
    await setUserSuspended(mod, u.id, false);
    expect(await db.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ status: "DEACTIVATED", deletionScheduledFor: expect.any(Date) });
    const other = await createUser();
    await setUserSuspended(mod, other.id, true);
    await setUserSuspended(mod, other.id, false);
    expect((await db.user.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("ACTIVE");
  });
});

/** Waits until another connection of this database is blocked on a lock (the account's row lock). */
async function untilSomeoneWaitsOnALock() {
  for (let i = 0; i < 200; i++) {
    const [row] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row!.n > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("nobody waited on the lock");
}

/**
 * Runs `contender` while another transaction holds the account's row lock, and erases the account (as
 * eraseAccount's final update does) in that transaction once `contender` waits on the lock.
 */
async function raceWithErasure(userId: string, contender: () => Promise<unknown>) {
  let result!: Promise<unknown>;
  await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      result = contender();
      result.catch(() => undefined);
      await untilSomeoneWaitsOnALock();
      await tx.user.update({
        where: { id: userId },
        data: { status: "DELETED", email: `deleted+${userId}@invalid.local`, username: `deleted-${userId}`, passwordHash: null, deletionScheduledFor: null },
      });
    },
    { timeout: 20_000 },
  );
  return result;
}

describe("account deletion races", () => {
  beforeEach(resetDb);

  it("a sign-in that loses the race with the erasure fails and leaves the tombstone deleted", async () => {
    const u = await createUser();
    await requestAccountDeletion(u, PASSWORD);
    await expect(raceWithErasure(u.id, () => authenticate(u.email, PASSWORD, { ip: "5.5.5.5" }))).rejects.toMatchObject({
      code: "VALIDATION",
      message: "Incorrect email or password.",
    });
    expect(await db.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ status: "DELETED", deletionScheduledFor: null, lastLoginAt: null });
    expect(await db.emailOutbox.count({ where: { userId: u.id, kind: "deletion-cancelled" } })).toBe(0);
  });

  it("a restore link that loses the race with the erasure is rejected and not consumed", async () => {
    const u = await createUser();
    await requestAccountDeletion(u, PASSWORD);
    const { token } = await restoreToken(u.id);
    await expect(raceWithErasure(u.id, () => cancelAccountDeletion(token))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).status).toBe("DELETED");
    expect((await db.authToken.findFirstOrThrow({ where: { userId: u.id, type: "ACCOUNT_RESTORE" } })).usedAt).toBeNull();
    expect(await db.auditLog.count({ where: { action: "auth.deletion_cancelled", entityId: u.id } })).toBe(0);
  });
});

describe("retention purge", () => {
  beforeEach(resetDb);

  // Email and notification purges are covered by tests/integration/retention.test.ts.
  it("deletes resolved reports past their retention period and keeps open and recent ones", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const u = await createUser();
    const days = RESOLVED_REPORT_RETENTION_DAYS;
    await db.report.createMany({
      data: [
        { id: "r-old", reporterId: u.id, targetType: "USER", targetId: u.id, reason: "SPAM", status: "DISMISSED", resolvedAt: ago(days + 1), createdAt: ago(days + 1) },
        { id: "r-open", reporterId: u.id, targetType: "USER", targetId: u.id, reason: "SPAM", status: "OPEN", createdAt: ago(days + 1) },
        { id: "r-recent", reporterId: u.id, targetType: "USER", targetId: u.id, reason: "SPAM", status: "ACTIONED", resolvedAt: ago(days - 1), createdAt: ago(days + 1) },
      ],
    });
    expect(await purgeResolvedReports({ now, batchSize: 1 })).toEqual({ deleted: 1 });
    expect((await db.report.findMany({ orderBy: { id: "asc" } })).map((r) => r.id)).toEqual(["r-open", "r-recent"]);
    expect(await purgeResolvedReports({ now })).toEqual({ deleted: 0 });
  });

  it("keeps the moderation history of a suspended account and clears old audit IPs", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const u = await createUser();
    const suspended = await createUser();
    await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });
    // The audit log is append-only (young entries can't be deleted), so start from an empty table.
    await db.$executeRawUnsafe(`TRUNCATE TABLE "AuditLog"`);
    await db.auditLog.createMany({
      data: [
        { id: "a-mod-suspended", action: "moderation.user_suspended", entityType: "User", entityId: suspended.id, createdAt: ago(400) },
        { id: "a-mod-active", action: "moderation.user_restored", entityType: "User", entityId: u.id, createdAt: ago(400) },
        { id: "a-old", action: "x", entityType: "User", ip: "1.1.1.1", createdAt: ago(400) },
        { id: "a-ip-old", action: "x", entityType: "User", ip: "2.2.2.2", createdAt: ago(AUDIT_LOG_IP_RETENTION_DAYS + 1) },
        { id: "a-recent", action: "x", entityType: "User", ip: "3.3.3.3", createdAt: ago(AUDIT_LOG_IP_RETENTION_DAYS - 1) },
      ],
    });

    expect(await purgeAuditLog({ now, days: 365 })).toEqual({ deleted: 2 });
    // "a-old" (with an IP) went with the purge above, so only "a-ip-old" is left to clear.
    expect(await clearAuditLogIps({ now, batchSize: 1 })).toEqual({ cleared: 1 });
    expect((await db.auditLog.findMany({ orderBy: { id: "asc" } })).map((a) => [a.id, a.ip])).toEqual([
      ["a-ip-old", null],
      ["a-mod-suspended", null],
      ["a-recent", "3.3.3.3"],
    ]);
    // Idempotent.
    expect(await purgeAuditLog({ now, days: 365 })).toEqual({ deleted: 0 });
    expect(await clearAuditLogIps({ now })).toEqual({ cleared: 0 });
    // The IP retention never goes below the 6-month legal floor for access logs.
    await expect(clearAuditLogIps({ now, days: 90 })).rejects.toThrow(/at least 183 days/);
  });

  it("never purges an account pending deletion, nor its restore link, before the grace period ends", async () => {
    const u = await createUser();
    const { scheduledFor } = await requestAccountDeletion(u, PASSWORD);
    const { token } = await restoreToken(u.id);
    // Every daily purge, run on the last day of the grace period.
    const now = new Date(scheduledFor.getTime() - DAY);
    await purgeExpiredAuth(now);
    await purgeResolvedReports({ now });
    await clearAuditLogIps({ now });
    expect(await eraseDueAccounts(now)).toEqual({ erased: 0 });
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).status).toBe("DEACTIVATED");
    await cancelAccountDeletion(token);
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).status).toBe("ACTIVE");
  });

  it("drops a pending email change when the deletion is requested", async () => {
    const u = await createUser();
    await db.user.update({ where: { id: u.id }, data: { pendingEmail: "new-address@example.com" } });
    await requestAccountDeletion(u, PASSWORD);
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).pendingEmail).toBeNull();
  });
});
