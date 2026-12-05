import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { authenticate, changePassword, createSession, requestAccountDeletion, resetPassword, viewerFromSessionToken } from "@/server/auth/service";
import {
  cancelTwoFactorEnrollment, completeLoginChallenge, confirmStepUp, confirmTwoFactorEnrollment, disableTwoFactor, getTwoFactorStatus,
  CODE_BACKOFF, issueLoginChallenge, MAX_PENDING_CHALLENGES, regenerateRecoveryCodes, startTwoFactorEnrollment,
} from "@/server/auth/two-factor";
import { STAFF_REAUTH_MINUTES } from "@/server/auth/types";
import { fileReport, listAuditLog, listReports, resolveReport } from "@/server/moderation";
import { createProject } from "@/server/projects";
import { assertProjectPermission } from "@/server/authz";
import { base32Decode, totp } from "@/server/security/totp";
import { sha256 } from "@/server/security/crypto";
import { createUser, deleteAccountNow, resetDb, type TestUser } from "../helpers";

const PASSWORD = "correct horse battery";

/** Moves the clock one TOTP step forward and returns the code for that step (each step is accepted once). */
function nextCode(secret: string) {
  vi.setSystemTime(Date.now() + 30_000);
  return totp(base32Decode(secret), Date.now());
}

async function enrol(u: TestUser, sessionToken: string | null = null) {
  await startTwoFactorEnrollment(u);
  const status = await getTwoFactorStatus(u);
  const secret = status.pending!.secret;
  const { recoveryCodes } = await confirmTwoFactorEnrollment(u, PASSWORD, nextCode(secret), sessionToken);
  return { secret, recoveryCodes };
}

const auditCount = (action: string, actorId?: string) => db.auditLog.count({ where: { action, ...(actorId ? { actorId } : {}) } });

describe("two-factor authentication", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    await resetDb();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("enrols only after a valid code, with the secret encrypted and recovery codes hashed", async () => {
    const u = await createUser();
    await startTwoFactorEnrollment(u);
    const status = await getTwoFactorStatus(u);
    expect(status.enabledAt).toBeNull();
    expect(status.pending!.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(status.pending!.uri).toContain(`secret=${status.pending!.secret}`);
    const row = await db.twoFactor.findUniqueOrThrow({ where: { userId: u.id } });
    expect(row.secret).toMatch(/^v2\.[A-Za-z0-9_-]{8}\./);
    expect(row.secret).not.toContain(status.pending!.secret);

    // Not on until confirmed: sign-in still takes the password alone.
    expect((await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" })).twoFactorChallenge).toBeNull();
    // A session alone can't bind an authenticator: the password is required, checked before the code.
    await expect(confirmTwoFactorEnrollment(u, "wrong password!", nextCode(status.pending!.secret), null)).rejects.toMatchObject({
      code: "VALIDATION", fieldErrors: { currentPassword: expect.any(String) },
    });
    expect((await db.twoFactor.findUniqueOrThrow({ where: { userId: u.id } })).enabledAt).toBeNull();
    await expect(confirmTwoFactorEnrollment(u, PASSWORD, "000000", null)).rejects.toMatchObject({ code: "VALIDATION", fieldErrors: { code: expect.any(String) } });
    expect(await auditCount("auth.two_factor_failed", u.id)).toBe(1);

    const { token } = await createSession(u.id);
    const { recoveryCodes } = await confirmTwoFactorEnrollment(u, PASSWORD, nextCode(status.pending!.secret), token);
    expect(recoveryCodes).toHaveLength(10);
    for (const c of recoveryCodes) expect(c).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);
    const stored = await db.recoveryCode.findMany({ where: { userId: u.id } });
    expect(stored).toHaveLength(10);
    for (const s of stored) expect(recoveryCodes.map((c) => c.replace(/-/g, ""))).not.toContain(s.codeHash);
    expect(await auditCount("auth.two_factor_enabled", u.id)).toBe(1);
    expect(await getTwoFactorStatus(u)).toMatchObject({ pending: null, recoveryCodesLeft: 10 });
    // The session that confirmed counts as verified.
    expect(await viewerFromSessionToken(token)).toMatchObject({ twoFactorEnabled: true, twoFactorVerifiedAt: expect.any(Date) });
    await expect(startTwoFactorEnrollment(u)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("restarts and cancels a pending enrolment", async () => {
    const u = await createUser();
    await startTwoFactorEnrollment(u);
    const first = (await getTwoFactorStatus(u)).pending!.secret;
    await startTwoFactorEnrollment(u);
    const second = (await getTwoFactorStatus(u)).pending!.secret;
    expect(second).not.toBe(first);
    await expect(confirmTwoFactorEnrollment(u, PASSWORD, nextCode(first), null)).rejects.toMatchObject({ code: "VALIDATION" });
    await cancelTwoFactorEnrollment(u);
    expect(await db.twoFactor.count()).toBe(0);
  });

  it("asks for a second step at sign-in that is not a session", async () => {
    const u = await createUser();
    const { secret } = await enrol(u);
    const { twoFactorChallenge } = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    expect(twoFactorChallenge).not.toBeNull();
    // Nothing that resolves to a viewer was issued, and the sign-in isn't complete yet.
    expect(await viewerFromSessionToken(twoFactorChallenge!.token)).toBeNull();
    expect(await db.session.count({ where: { userId: u.id } })).toBe(0);
    expect(await auditCount("auth.login", u.id)).toBe(0);
    expect(await auditCount("auth.two_factor_challenged", u.id)).toBe(1);

    await expect(completeLoginChallenge(twoFactorChallenge!.token, "123456")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(completeLoginChallenge("forged", nextCode(secret))).rejects.toThrow(/expired/);
    const code = nextCode(secret);
    expect(await completeLoginChallenge(twoFactorChallenge!.token, code)).toEqual({ userId: u.id, method: "totp" });
    expect(await db.auditLog.findFirst({ where: { action: "auth.login", actorId: u.id } })).toMatchObject({ metadata: { twoFactor: "totp" } });
    // The challenge is single-use, and the same code can't be replayed on a new one.
    await expect(completeLoginChallenge(twoFactorChallenge!.token, nextCode(secret))).rejects.toThrow(/expired/);
    const again = await issueLoginChallenge(u.id);
    await expect(completeLoginChallenge(again.token, code)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("keeps a sign-in in progress elsewhere when another one starts", async () => {
    const u = await createUser();
    const { secret } = await enrol(u);
    const first = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    const second = await authenticate(u.email, PASSWORD, { ip: "2.2.2.2" });
    await expect(completeLoginChallenge(first.twoFactorChallenge!.token, nextCode(secret))).resolves.toMatchObject({ userId: u.id });
    await expect(completeLoginChallenge(second.twoFactorChallenge!.token, nextCode(secret))).resolves.toMatchObject({ userId: u.id });
  });

  it("expires the second step", async () => {
    const u = await createUser();
    const { secret } = await enrol(u);
    const { twoFactorChallenge } = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await expect(completeLoginChallenge(twoFactorChallenge!.token, nextCode(secret))).rejects.toThrow(/expired/);
  });

  it("rate-limits code attempts per account", async () => {
    const u = await createUser();
    const { secret } = await enrol(u);
    const { twoFactorChallenge } = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    for (let i = 0; i < 5; i++) await expect(completeLoginChallenge(twoFactorChallenge!.token, "000000")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(completeLoginChallenge(twoFactorChallenge!.token, nextCode(secret))).rejects.toMatchObject({ code: "RATE_LIMITED" });
    // The budget is per account, shared by every place that takes a code.
    await expect(regenerateRecoveryCodes(u, nextCode(secret))).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(await auditCount("auth.two_factor_failed", u.id)).toBe(5);
  });

  it("backs off exponentially after the free attempts, up to a cap", async () => {
    const u = await createUser();
    const { secret } = await enrol(u);
    const key = `twoFactor:${u.id}`;
    // The backoff runs on the database clock: move the last attempt back instead of the test clock.
    const lastAttemptAgo = (sec: number) => db.$executeRaw`UPDATE "RateLimit" SET "windowStart" = now() - make_interval(secs => ${sec}) WHERE "key" = ${key}`;
    const attempt = () => regenerateRecoveryCodes(u, "000000");
    for (let i = 0; i < 5; i++) await expect(attempt()).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(attempt()).rejects.toMatchObject({ code: "RATE_LIMITED" });
    // 6th attempt: 30s after the last one.
    await lastAttemptAgo(CODE_BACKOFF.baseSec - 2);
    await expect(attempt()).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await lastAttemptAgo(CODE_BACKOFF.baseSec + 1);
    await expect(attempt()).rejects.toMatchObject({ code: "VALIDATION" });
    // 7th: the wait has doubled to 60s.
    await lastAttemptAgo(CODE_BACKOFF.baseSec * 2 - 2);
    await expect(attempt()).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await lastAttemptAgo(CODE_BACKOFF.baseSec * 2 + 1);
    await expect(attempt()).rejects.toMatchObject({ code: "VALIDATION" });
    // A very long streak still waits at most maxSec.
    await db.rateLimit.update({ where: { key }, data: { count: 25 } });
    await lastAttemptAgo(CODE_BACKOFF.maxSec - 5);
    await expect(attempt()).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await lastAttemptAgo(CODE_BACKOFF.maxSec + 1);
    await expect(attempt()).rejects.toMatchObject({ code: "VALIDATION" });
    // Changing the password lifts the backoff at once.
    await changePassword(u, PASSWORD, "a brand new password", null);
    await expect(regenerateRecoveryCodes(u, nextCode(secret))).resolves.toMatchObject({ recoveryCodes: expect.any(Array) });
  });

  it("lifts the code backoff on password reset", async () => {
    const u = await createUser();
    const { secret } = await enrol(u);
    for (let i = 0; i < 6; i++) await regenerateRecoveryCodes(u, "000000").catch(() => undefined);
    await expect(regenerateRecoveryCodes(u, nextCode(secret))).rejects.toMatchObject({ code: "RATE_LIMITED" });
    const token = "reset-token-for-backoff-test";
    await db.authToken.create({ data: { userId: u.id, type: "PASSWORD_RESET", tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600_000) } });
    await resetPassword(token, "a brand new password");
    await expect(regenerateRecoveryCodes(u, nextCode(secret))).resolves.toMatchObject({ recoveryCodes: expect.any(Array) });
  });

  it("keeps only the newest pending second steps", async () => {
    const u = await createUser();
    await enrol(u);
    const tokens = [];
    for (let i = 0; i < MAX_PENDING_CHALLENGES + 2; i++) {
      tokens.push((await issueLoginChallenge(u.id)).token);
      vi.setSystemTime(Date.now() + 1000);
    }
    const kept = await db.authToken.findMany({ where: { userId: u.id, type: "TWO_FACTOR_LOGIN" }, select: { tokenHash: true } });
    expect(kept.map((t) => t.tokenHash).sort()).toEqual(tokens.slice(-MAX_PENDING_CHALLENGES).map(sha256).sort());
  });

  it("signs in once with each recovery code and audits its use", async () => {
    const u = await createUser();
    const { recoveryCodes } = await enrol(u);
    const first = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    // Typed loosely: upper case, no dashes, spaces.
    const typed = ` ${recoveryCodes[0]!.replace(/-/g, "").toUpperCase()} `;
    expect(await completeLoginChallenge(first.twoFactorChallenge!.token, typed)).toMatchObject({ method: "recovery" });
    expect(await db.auditLog.findFirst({ where: { action: "auth.recovery_code_used", actorId: u.id } })).toMatchObject({ metadata: { purpose: "login", remaining: 9 } });
    const second = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    await expect(completeLoginChallenge(second.twoFactorChallenge!.token, recoveryCodes[0]!)).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await getTwoFactorStatus(u)).toMatchObject({ recoveryCodesLeft: 9 });
  });

  it("replaces recovery codes", async () => {
    const u = await createUser();
    const { secret, recoveryCodes } = await enrol(u);
    const { recoveryCodes: fresh } = await regenerateRecoveryCodes(u, nextCode(secret));
    expect(fresh).toHaveLength(10);
    expect(fresh).not.toContain(recoveryCodes[0]);
    expect(await auditCount("auth.recovery_codes_regenerated", u.id)).toBe(1);
    const { twoFactorChallenge } = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    await expect(completeLoginChallenge(twoFactorChallenge!.token, recoveryCodes[0]!)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(completeLoginChallenge(twoFactorChallenge!.token, fresh[0]!)).resolves.toMatchObject({ method: "recovery" });
  });

  it("turns off only with the password and a code", async () => {
    const u = await createUser();
    const { secret } = await enrol(u);
    const { token } = await createSession(u.id, {}, { twoFactorVerified: true });
    await expect(disableTwoFactor(u, "wrong password!", nextCode(secret))).rejects.toMatchObject({ fieldErrors: { currentPassword: expect.any(String) } });
    await expect(disableTwoFactor(u, PASSWORD, "000000")).rejects.toMatchObject({ fieldErrors: { code: expect.any(String) } });
    await disableTwoFactor(u, PASSWORD, nextCode(secret));
    expect(await db.twoFactor.count({ where: { userId: u.id } })).toBe(0);
    expect(await db.recoveryCode.count({ where: { userId: u.id } })).toBe(0);
    expect(await viewerFromSessionToken(token)).toMatchObject({ twoFactorEnabled: false, twoFactorVerifiedAt: null });
    expect(await auditCount("auth.two_factor_disabled", u.id)).toBe(1);
    expect((await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" })).twoFactorChallenge).toBeNull();
    await expect(disableTwoFactor(u, PASSWORD, "123456")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("keeps the second step after a password reset and clears pending challenges", async () => {
    const u = await createUser();
    await enrol(u);
    const pending = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    const token = "reset-token-for-two-factor-test";
    await db.authToken.create({ data: { userId: u.id, type: "PASSWORD_RESET", tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3600_000) } });
    const user = await resetPassword(token, "a brand new password");
    // The action sends the user to the second step instead of starting a session.
    expect(user.twoFactor?.enabledAt).toBeInstanceOf(Date);
    expect(await db.authToken.count({ where: { tokenHash: sha256(pending.twoFactorChallenge!.token) } })).toBe(0);
  });

  it("erases two-factor data with the account", async () => {
    const u = await createUser();
    await enrol(u);
    await deleteAccountNow(u, PASSWORD);
    expect(await db.twoFactor.count()).toBe(0);
    expect(await db.recoveryCode.count()).toBe(0);
  });

  it("cancels a pending deletion only once the second factor is accepted", async () => {
    const u = await createUser();
    const { secret } = await enrol(u);
    await requestAccountDeletion(u, PASSWORD);
    const { twoFactorChallenge } = await authenticate(u.email, PASSWORD, { ip: "1.1.1.1" });
    // The password alone changes nothing: the account stays deactivated and scheduled for erasure.
    expect(await db.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ status: "DEACTIVATED", deletionScheduledFor: expect.any(Date) });
    await completeLoginChallenge(twoFactorChallenge!.token, nextCode(secret), { ip: "1.1.1.1" });
    expect(await db.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ status: "ACTIVE", deletionScheduledFor: null });
    expect(await auditCount("auth.deletion_cancelled", u.id)).toBe(1);
    expect(await db.auditLog.findFirst({ where: { action: "auth.login", actorId: u.id }, orderBy: { createdAt: "desc" } })).toMatchObject({ metadata: { twoFactor: "totp" } });
  });
});

describe("staff enforcement", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    await resetDb();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The actor a request would carry: built from the session, as the app does. */
  async function actorFor(sessionToken: string) {
    return (await viewerFromSessionToken(sessionToken))!;
  }

  it("requires a recent second factor for moderation tools", async () => {
    const mod = await createUser({ role: "MODERATOR" });
    const member = await createUser();
    // About someone else: moderators can't resolve reports about themselves (MOD-01).
    const target = await createUser();
    const r = await fileReport(member, { targetType: "USER", targetId: target.id, reason: "SPAM" });

    // Password-only session: no staff tools.
    const plain = await createSession(mod.id);
    expect(await actorFor(plain.token)).toMatchObject({ twoFactorEnabled: false, twoFactorVerifiedAt: null });
    await expect(listReports(await actorFor(plain.token))).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(resolveReport(await actorFor(plain.token), r.id, "dismiss")).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });

    // Enrolling verifies the session that confirmed it.
    const { secret } = await enrol(mod, plain.token);
    await expect(listReports(await actorFor(plain.token))).resolves.toHaveLength(1);

    // Signing in with a code opens the tools; they close again after the window.
    const { twoFactorChallenge } = await authenticate(mod.email, PASSWORD, { ip: "1.1.1.1" });
    const { userId } = await completeLoginChallenge(twoFactorChallenge!.token, nextCode(secret));
    const session = await createSession(userId, {}, { twoFactorVerified: true });
    await expect(listAuditLog(await actorFor(session.token))).resolves.toBeTruthy();
    vi.setSystemTime(Date.now() + (STAFF_REAUTH_MINUTES + 1) * 60_000);
    await expect(listAuditLog(await actorFor(session.token))).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });

    // Step-up re-authenticates this session only.
    await expect(confirmStepUp(await actorFor(session.token), "000000", session.token)).rejects.toMatchObject({ code: "VALIDATION" });
    await confirmStepUp(await actorFor(session.token), nextCode(secret), session.token);
    await resolveReport(await actorFor(session.token), r.id, "dismiss");
    await expect(listReports(await actorFor(plain.token))).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(await auditCount("auth.two_factor_step_up", mod.id)).toBe(1);

    // Members stay forbidden whatever their second factor.
    const memberSession = await createSession(member.id, {}, { twoFactorVerified: true });
    await expect(listReports(await actorFor(memberSession.token))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("grants staff visibility of private projects only with a recent second factor", async () => {
    const owner = await createUser();
    const admin = await createUser({ role: "ADMIN" });
    const project = await createProject(owner, {
      name: "Secret lab", slug: "secret-lab", summary: "Private work in progress.", category: "AI_ML", stage: "PROTOTYPE", visibility: "PRIVATE",
      isOpenSource: false, acceptsBeginners: false, tech: [], topics: [],
    } as unknown as Parameters<typeof createProject>[1]);
    await expect(assertProjectPermission(admin, project.id, "view")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(assertProjectPermission({ ...admin, twoFactorVerifiedAt: new Date() }, project.id, "view")).resolves.toBeNull();
  });
});
