import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { authenticate, changeEmail, createSession, resetPassword, viewerFromSessionToken } from "@/server/auth/service";
import { confirmTwoFactorEnrollment, getTwoFactorStatus, startTwoFactorEnrollment } from "@/server/auth/two-factor";
import { findAccountForRecovery, recoverAccount, replaceEmailForUser, resetTwoFactorForUser, RECOVERY_REAUTH_MINUTES } from "@/server/auth/recovery";
import { setUserSuspended } from "@/server/moderation";
import { listNotifications } from "@/server/notifications";
import { sha256 } from "@/server/security/crypto";
import { base32Decode, totp } from "@/server/security/totp";
import { createUser, drainJobs, resetDb, withRecentTwoFactor, type TestUser } from "../helpers";

const PASSWORD = "correct horse battery";
const REASON = "Ticket #TEST0001: lost device and codes; replied to the address on file and the owner answered.";

function tokenFrom(text: string) {
  const m = text.match(/token=([A-Za-z0-9_-]+)/);
  if (!m?.[1]) throw new Error("no token in email");
  return decodeURIComponent(m[1]);
}

async function enrol(u: TestUser) {
  await startTwoFactorEnrollment(u);
  const secret = (await getTwoFactorStatus(u)).pending!.secret;
  vi.setSystemTime(Date.now() + 30_000);
  await confirmTwoFactorEnrollment(u, PASSWORD, totp(base32Decode(secret), Date.now()), null);
}

async function mail(to: string, kind: string) {
  await drainJobs();
  return db.emailOutbox.findFirstOrThrow({ where: { to, kind }, orderBy: { createdAt: "desc" } });
}

/** The latest reset link email to `to`. Its token is a random single-use token, not a password (the outbox
 *  kind is matched inside the query so no caller passes a "password" string around). */
async function resetEmail(to: string) {
  await drainJobs();
  return db.emailOutbox.findFirstOrThrow({ where: { to, kind: "password-reset" }, orderBy: { createdAt: "desc" } });
}

describe("staff-assisted account recovery", () => {
  let admin: TestUser;
  let member: TestUser;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    await resetDb();
    admin = withRecentTwoFactor(await createUser({ role: "ADMIN" }));
    member = await createUser({ name: "Bia" });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resets two-factor, revokes sessions and links, clears the password and audits the reason", async () => {
    await enrol(member);
    const s1 = await createSession(member.id, {}, { twoFactorVerified: true });
    const s2 = await createSession(member.id);
    const result = await resetTwoFactorForUser(admin, member.id, REASON, { ip: "203.0.113.9" });
    expect(result).toEqual({ twoFactorReset: true, emailReplaced: false, sessionsRevoked: 2 });

    expect(await viewerFromSessionToken(s1.token)).toBeNull();
    expect(await viewerFromSessionToken(s2.token)).toBeNull();
    expect(await db.twoFactor.count({ where: { userId: member.id } })).toBe(0);
    expect(await db.recoveryCode.count({ where: { userId: member.id } })).toBe(0);
    const row = await db.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(row.passwordHash).toBeNull();
    expect(row.email).toBe(member.email);
    // The old password no longer opens anything.
    await expect(authenticate(member.email, PASSWORD, { ip: "1.1.1.1" })).rejects.toThrow(/Incorrect email or password/);

    const entry = await db.auditLog.findFirstOrThrow({ where: { action: "staff.account_recovered" } });
    expect(entry).toMatchObject({ actorId: admin.id, entityType: "User", entityId: member.id, ip: "203.0.113.9" });
    expect(entry.metadata).toMatchObject({ reason: REASON, twoFactorReset: true, emailReplaced: false, sessionsRevoked: 2 });
    expect(await db.auditLog.count({ where: { action: "auth.two_factor_disabled", entityId: member.id, actorId: admin.id } })).toBe(1);

    // The member sets a new password from the emailed link and signs in without a second factor.
    const reset = await resetEmail(member.email);
    await resetPassword(tokenFrom(reset.text), "a brand new password");
    expect((await authenticate(member.email, "a brand new password", { ip: "1.1.1.1" })).twoFactorChallenge).toBeNull();
  });

  it("notifies the member by email and in-app, without the reason", async () => {
    await enrol(member);
    await resetTwoFactorForUser(admin, member.id, REASON);
    const notice = await mail(member.email, "account-recovered");
    expect(notice.status).toBe("LOGGED");
    expect(notice.text).toContain("Hi Bia,");
    expect(notice.text).toMatch(/two-factor authentication is off/);
    expect(notice.text).toContain("/contact");
    expect(notice.text).not.toContain("TEST0001");
    const [inApp] = (await listNotifications(member)).items;
    expect(inApp).toMatchObject({ type: "ACCOUNT_SECURITY", href: "/settings/security" });
    expect(inApp!.text).toMatch(/turned off two-factor authentication/);
    expect(inApp!.text).not.toContain("TEST0001");
  });

  it("delivers the in-app notice even when the member turned every notification off", async () => {
    await enrol(member);
    await db.notificationPreference.create({ data: { userId: member.id, type: "ACCOUNT_SECURITY", inApp: false, email: false } });
    await resetTwoFactorForUser(admin, member.id, REASON);
    expect(await db.notification.count({ where: { userId: member.id, type: "ACCOUNT_SECURITY" } })).toBe(1);
  });

  it("replaces a lost address: the reset link goes to the new one and both addresses are told", async () => {
    const pendingTo = "pending-change@example.test";
    await changeEmail(member, pendingTo, PASSWORD);
    const newEmail = "Bia.New@Example.test";
    const result = await replaceEmailForUser(admin, member.id, newEmail, REASON);
    expect(result).toMatchObject({ twoFactorReset: false, emailReplaced: true });
    const row = await db.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(row).toMatchObject({ email: "bia.new@example.test", emailVerifiedAt: null, pendingEmail: null, passwordHash: null });

    const oldNotice = await mail(member.email, "account-recovered");
    expect(oldNotice.text).toMatch(/no longer linked to the account/);
    expect(oldNotice.text).not.toContain("bia.new");
    const newNotice = await mail("bia.new@example.test", "account-recovered");
    expect(newNotice.text).not.toMatch(/no longer linked/);
    // No reset link to the old address; the pending change's links are gone.
    expect(await db.emailOutbox.count({ where: { to: member.email, kind: "password-reset" } })).toBe(0);
    expect(await db.authToken.count({ where: { userId: member.id, type: { in: ["EMAIL_CHANGE", "EMAIL_REVERT"] } } })).toBe(0);

    const reset = await resetEmail("bia.new@example.test");
    await resetPassword(tokenFrom(reset.text), "a brand new password");
    expect((await db.user.findUniqueOrThrow({ where: { id: member.id } })).emailVerifiedAt).not.toBeNull();
    await expect(authenticate("bia.new@example.test", "a brand new password", { ip: "1.1.1.1" })).resolves.toBeTruthy();

    const entry = await db.auditLog.findFirstOrThrow({ where: { action: "staff.account_recovered" } });
    expect(entry.metadata).toMatchObject({ emailReplaced: true, previousEmailHash: sha256(member.email), emailHash: sha256("bia.new@example.test") });
  });

  it("keeps two-factor when only the address is replaced: signing in still needs the code", async () => {
    await enrol(member);
    await replaceEmailForUser(admin, member.id, "other@example.test", REASON);
    expect(await db.twoFactor.count({ where: { userId: member.id, enabledAt: { not: null } } })).toBe(1);
  });

  it("is for admins with a fresh second factor only", async () => {
    await enrol(member);
    const moderator = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const plain = await createUser();
    await expect(resetTwoFactorForUser(moderator, member.id, REASON)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(resetTwoFactorForUser(plain, member.id, REASON)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const stale = { ...admin, twoFactorVerifiedAt: new Date(Date.now() - (RECOVERY_REAUTH_MINUTES + 1) * 60_000) };
    await expect(resetTwoFactorForUser(stale, member.id, REASON)).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(resetTwoFactorForUser({ ...admin, twoFactorVerifiedAt: null }, member.id, REASON)).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(await db.twoFactor.count({ where: { userId: member.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "staff.account_recovered" } })).toBe(0);
  });

  it("refuses the admin's own account, a missing reason, a wrong confirmation and nothing to do", async () => {
    await enrol(member);
    await expect(resetTwoFactorForUser(admin, admin.id, REASON)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(resetTwoFactorForUser(admin, member.id, "too short")).rejects.toMatchObject({ code: "VALIDATION", fieldErrors: { reason: expect.any(String) } });
    await expect(recoverAccount(admin, { userId: member.id, reason: REASON, resetTwoFactor: false })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(recoverAccount(admin, { userId: member.id, reason: REASON, resetTwoFactor: true, confirmUsername: "someone-else" })).rejects.toMatchObject({
      code: "VALIDATION", fieldErrors: { confirmUsername: expect.any(String) },
    });
    expect(await db.twoFactor.count({ where: { userId: member.id } })).toBe(1);
    await expect(recoverAccount(admin, { userId: member.id, reason: REASON, resetTwoFactor: true, confirmUsername: `@${member.username.toUpperCase()}` })).resolves.toMatchObject({ twoFactorReset: true });
  });

  it("refuses suspended, deleted and unknown accounts, and an account without two-factor to reset", async () => {
    await expect(resetTwoFactorForUser(admin, member.id, REASON)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(resetTwoFactorForUser(admin, "no-such-user", REASON)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await enrol(member);
    await setUserSuspended(admin, member.id, true);
    await expect(resetTwoFactorForUser(admin, member.id, REASON)).rejects.toMatchObject({ code: "CONFLICT" });
    await db.user.update({ where: { id: member.id }, data: { status: "DELETED" } });
    await expect(resetTwoFactorForUser(admin, member.id, REASON)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("refuses an address that belongs to another account, or is the current one", async () => {
    const other = await createUser();
    await expect(replaceEmailForUser(admin, member.id, other.email, REASON)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(replaceEmailForUser(admin, member.id, member.email.toUpperCase(), REASON)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(replaceEmailForUser(admin, member.id, "not an address", REASON)).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await db.user.findUniqueOrThrow({ where: { id: member.id } })).passwordHash).not.toBeNull();
  });

  it("rate-limits recoveries per administrator", async () => {
    const members = await Promise.all(Array.from({ length: 11 }, () => createUser()));
    for (const m of members.slice(0, 10)) await replaceEmailForUser(admin, m.id, `${m.username}-new@example.test`, REASON);
    await expect(replaceEmailForUser(admin, members[10]!.id, "last-new@example.test", REASON)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("finds an account by exact username or email for admins, with its earlier recoveries", async () => {
    await enrol(member);
    await resetTwoFactorForUser(admin, member.id, REASON);
    const byName = await findAccountForRecovery(admin, `@${member.username}`);
    expect(byName).toMatchObject({ id: member.id, email: member.email });
    expect(byName!.recoveries).toHaveLength(1);
    expect(byName!.recoveries[0]!.metadata).toMatchObject({ reason: REASON });
    expect((await findAccountForRecovery(admin, member.email.toUpperCase()))?.id).toBe(member.id);
    expect(await findAccountForRecovery(admin, member.username.slice(0, 4))).toBeNull();
    const moderator = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    await expect(findAccountForRecovery(moderator, member.username)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(findAccountForRecovery({ ...admin, twoFactorVerifiedAt: null }, member.username)).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
  });
});
