import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import {
  authenticate,
  changePassword,
  changeEmail,
  createSession,
  deactivateAccount,
  deleteAccount,
  requestPasswordReset,
  resetPassword,
  signup,
  verifyEmail,
  viewerFromSessionToken,
} from "@/server/auth/service";
import { getPublicProfile } from "@/server/profiles";
import { sha256 } from "@/server/security/crypto";
import { setChallengeProvider, type ChallengeProvider } from "@/server/security/turnstile";
import { setBreachedPasswordCheck } from "@/server/security/pwned-passwords";
import { createUser, drainJobs, resetDb } from "../helpers";

/** Emails are sent by the `send-email` job: run the queue as the worker would, then read the outbox. */
async function sentMail({ where }: { where: { to: string; kind: string } }) {
  await drainJobs();
  return db.emailOutbox.findFirstOrThrow({ where, orderBy: { createdAt: "desc" } });
}

function tokenFrom(text: string) {
  const m = text.match(/token=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("no token in email");
  return decodeURIComponent(m[1]);
}

describe("authentication", () => {
  beforeEach(resetDb);

  it("signs up with a profile, a handle and a verification email", async () => {
    const u = await signup({ displayName: "Ana Silva", username: "ana", email: "Ana@Example.test", password: "correct horse battery" });
    const profile = await db.profile.findUnique({ where: { userId: u.id } });
    expect(profile?.displayName).toBe("Ana Silva");
    expect(await db.handle.findUnique({ where: { handle: "ana" } })).toMatchObject({ userId: u.id });
    expect(u.passwordHash).toMatch(/^scrypt\$/);
    const mail = await sentMail({ where: { to: "ana@example.test", kind: "verify-email" } });
    expect(mail).not.toBeNull();

    const userId = await verifyEmail(tokenFrom(mail!.text));
    expect(userId).toBe(u.id);
    expect((await db.user.findUnique({ where: { id: u.id } }))?.emailVerifiedAt).not.toBeNull();
    // Tokens are single-use.
    await expect(verifyEmail(tokenFrom(mail!.text))).rejects.toThrow(/invalid or has expired/);
  });

  it("generates a unique username from the name when none is chosen", async () => {
    const a = await signup({ displayName: "Ana Silva", email: "ana1@example.test", password: "correct horse battery" });
    const b = await signup({ displayName: "Ana Silva", email: "ana2@example.test", password: "correct horse battery" });
    const c = await signup({ displayName: "李明", email: "li@example.test", password: "correct horse battery" });
    expect(a.username).toBe("ana-silva");
    expect(b.username).toMatch(/^ana-silva-\d{4}$/);
    expect(c.username).toMatch(/^member-\d{4}$/);
    for (const u of [a, b, c]) expect(await db.handle.findUnique({ where: { handle: u.username } })).toMatchObject({ userId: u.id });
    // The username never leaks the email address.
    expect(c.username).not.toContain("li");
  });

  it("rejects duplicate emails (case-insensitive) and taken handles", async () => {
    await signup({ displayName: "Ana", username: "ana", email: "ana@example.test", password: "correct horse battery" });
    await expect(signup({ displayName: "Ana 2", username: "ana2", email: "ANA@example.test", password: "correct horse battery" })).rejects.toMatchObject({ fieldErrors: { email: expect.any(String) } });
    await expect(signup({ displayName: "Ana 3", username: "ana", email: "ana3@example.test", password: "correct horse battery" })).rejects.toMatchObject({ fieldErrors: { username: expect.any(String) } });
  });

  it("logs in, resolves sessions and rejects wrong passwords", async () => {
    const u = await createUser({ username: "bob" });
    await expect(authenticate(u.email, "wrong password!!", { ip: "1.1.1.1" })).rejects.toThrow(/Incorrect/);
    await expect(authenticate("nobody@example.test", "whatever123", { ip: "1.1.1.1" })).rejects.toThrow(/Incorrect/);
    const user = await authenticate(u.email, "correct horse battery", { ip: "1.1.1.1" });
    const { token } = await createSession(user.id);
    const viewer = await viewerFromSessionToken(token);
    expect(viewer).toMatchObject({ id: u.id, username: "bob", emailVerified: true });
    expect(viewer).not.toHaveProperty("passwordHash");
    expect(await viewerFromSessionToken("forged-token")).toBeNull();
  });

  it("rate-limits repeated failed logins", async () => {
    const u = await createUser();
    for (let i = 0; i < 10; i++) await authenticate(u.email, "nope-nope-nope", { ip: "9.9.9.9" }).catch(() => undefined);
    await expect(authenticate(u.email, "correct horse battery", { ip: "9.9.9.9" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("throttles failed logins per account no matter which IP they claim", async () => {
    const u = await createUser();
    // A rotating (spoofed) client address gets a fresh per-IP bucket each time, not a fresh account budget.
    for (let i = 0; i < 5; i++) {
      await expect(authenticate(u.email, "nope-nope-nope", { ip: `198.51.100.${i}` })).rejects.toMatchObject({ code: "VALIDATION" });
    }
    await expect(authenticate(u.email, "correct horse battery", { ip: "203.0.113.1" })).rejects.toMatchObject({ code: "RATE_LIMITED" });

    // Exponential backoff: after the first 30s wait one more attempt is allowed, then 60s.
    const key = `loginAccount:${u.email}`;
    await db.rateLimit.update({ where: { key }, data: { windowStart: new Date(Date.now() - 31_000) } });
    await expect(authenticate(u.email, "nope-nope-nope", { ip: "203.0.113.2" })).rejects.toMatchObject({ code: "VALIDATION" });
    await db.rateLimit.update({ where: { key }, data: { windowStart: new Date(Date.now() - 31_000) } });
    await expect(authenticate(u.email, "correct horse battery", { ip: "203.0.113.3" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await db.rateLimit.update({ where: { key }, data: { windowStart: new Date(Date.now() - 61_000) } });

    // A successful login clears the account streak.
    await expect(authenticate(u.email, "correct horse battery", { ip: "203.0.113.4" })).resolves.toBeTruthy();
    expect(await db.rateLimit.findUnique({ where: { key } })).toBeNull();
  });

  it("keeps the backoff finite for a very long streak", async () => {
    const u = await createUser();
    const key = `loginAccount:${u.email}`;
    await db.rateLimit.create({ data: { key, count: 5000, windowStart: new Date() } });
    await expect(authenticate(u.email, "correct horse battery", { ip: "203.0.113.5" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    // The longest wait is capped (1 hour) and the stored count stops growing.
    await db.rateLimit.update({ where: { key }, data: { windowStart: new Date(Date.now() - 61 * 60_000) } });
    await expect(authenticate(u.email, "nope-nope-nope", { ip: "203.0.113.6" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await db.rateLimit.findUniqueOrThrow({ where: { key } })).count).toBe(25);
  });

  it("lifts the sign-in backoff once the owner resets the password", async () => {
    const u = await createUser();
    for (let i = 0; i < 6; i++) await authenticate(u.email, "nope-nope-nope", { ip: `198.51.100.${i}` }).catch(() => undefined);
    await requestPasswordReset(u.email, { ip: "2.2.2.2" });
    const mail = await sentMail({ where: { to: u.email, kind: "password-reset" } });
    await resetPassword(tokenFrom(mail.text), "a brand new password");
    await expect(authenticate(u.email, "a brand new password", { ip: "2.2.2.3" })).resolves.toBeTruthy();
  });

  it("purges only rate-limit counters whose windows have ended", async () => {
    const { purgeStaleRateLimits } = await import("@/server/security/rate-limit");
    await db.rateLimit.createMany({ data: [
      { key: "login:old", count: 3, windowStart: new Date(Date.now() - 25 * 3600_000) },
      { key: "loginAccount:fresh", count: 3, windowStart: new Date(Date.now() - 23 * 3600_000) },
    ] });
    await expect(purgeStaleRateLimits()).resolves.toEqual({ deleted: 1 });
    expect((await db.rateLimit.findMany({ select: { key: true } })).map((r) => r.key)).toEqual(["loginAccount:fresh"]);
  });

  it("uses site-wide and per-address budgets when the client address is unknown", async () => {
    await signup({ displayName: "No Ip", username: "noip", email: "noip@example.test", password: "correct horse battery" });
    expect(await db.rateLimit.findUnique({ where: { key: "signup:*" } })).toMatchObject({ count: 1 });
    // Case variants share one bucket, which holds more than the per-IP limit.
    for (let i = 0; i < 20; i++) await requestPasswordReset(i % 2 ? "NoIp@Example.test" : "noip@example.test");
    await expect(requestPasswordReset("noip@example.test")).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("emails the owner once when failures start being throttled", async () => {
    const u = await createUser();
    for (let i = 0; i < 8; i++) await authenticate(u.email, "nope-nope-nope", { ip: `198.51.100.${i}` }).catch(() => undefined);
    await vi.waitFor(async () => expect(await db.emailOutbox.count({ where: { to: u.email, kind: "failed-logins" } })).toBe(1));
    await new Promise((r) => setTimeout(r, 50));
    // Queued for the worker, not sent in the login request.
    expect(await db.emailOutbox.findFirstOrThrow({ where: { to: u.email, kind: "failed-logins" } })).toMatchObject({ status: "QUEUED" });
    expect(await db.job.count({ where: { type: "send-email", status: "PENDING" } })).toBe(1);
    await drainJobs();
    expect(await db.emailOutbox.findMany({ where: { to: u.email, kind: "failed-logins" }, select: { status: true } })).toEqual([{ status: "LOGGED" }]);
  });

  it("audits failed logins for unknown emails with a hash of the address", async () => {
    await expect(authenticate(" Ghost@Example.test", "whatever123", { ip: "1.1.1.1" })).rejects.toThrow(/Incorrect/);
    const entry = await db.auditLog.findFirstOrThrow({ where: { action: "auth.login_failed" } });
    expect(entry).toMatchObject({ actorId: null, entityId: null, ip: "1.1.1.1", metadata: { emailHash: sha256("ghost@example.test") } });
    expect(JSON.stringify(entry)).not.toContain("ghost");
  });

  it("resets the password through an emailed token and revokes sessions", async () => {
    const u = await createUser();
    const { token: session } = await createSession(u.id);
    await requestPasswordReset(u.email, { ip: "2.2.2.2" });
    await requestPasswordReset("unknown@example.test", { ip: "2.2.2.2" }); // silent
    const mail = await sentMail({ where: { to: u.email, kind: "password-reset" } });
    await resetPassword(tokenFrom(mail!.text), "a brand new password");
    expect(await viewerFromSessionToken(session)).toBeNull();
    await expect(authenticate(u.email, "a brand new password", { ip: "2.2.2.3" })).resolves.toBeTruthy();
  });

  it("changes password only with the current one and signs out other sessions", async () => {
    const u = await createUser();
    const a = await createSession(u.id);
    const b = await createSession(u.id);
    await expect(changePassword(u, "wrong", "another good password", a.token)).rejects.toMatchObject({ fieldErrors: { currentPassword: expect.any(String) } });
    await changePassword(u, "correct horse battery", "another good password", a.token);
    expect(await viewerFromSessionToken(a.token)).not.toBeNull();
    expect(await viewerFromSessionToken(b.token)).toBeNull();
  });

  it("deactivates (hidden, reactivated on login) and suspends accounts", async () => {
    const u = await createUser({ username: "carla" });
    await deactivateAccount(u, "correct horse battery");
    expect(await getPublicProfile(null, "carla")).toBeNull();
    await authenticate(u.email, "correct horse battery", { ip: "3.3.3.3" });
    expect((await db.user.findUnique({ where: { id: u.id } }))?.status).toBe("ACTIVE");
    await db.user.update({ where: { id: u.id }, data: { status: "SUSPENDED" } });
    await expect(authenticate(u.email, "correct horse battery", { ip: "3.3.3.4" })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("erases personal data on account deletion", async () => {
    const u = await createUser({ username: "dora" });
    await db.post.create({ data: { authorId: u.id, body: "hello" } });
    await deleteAccount(u, "correct horse battery");
    const row = await db.user.findUnique({ where: { id: u.id }, include: { profile: true } });
    expect(row?.status).toBe("DELETED");
    expect(row?.email).not.toContain("dora");
    expect(row?.passwordHash).toBeNull();
    expect(row?.profile).toBeNull();
    expect(await db.post.count({ where: { authorId: u.id } })).toBe(0);
    expect(await db.handle.findUnique({ where: { handle: "dora" } })).toBeNull();
  });
});

describe("data portability", () => {
  beforeEach(resetDb);
  it("exports the user's data without secrets", async () => {
    const { exportAccountData } = await import("@/server/auth/service");
    const u = await createUser({ username: "exporter" });
    await db.post.create({ data: { authorId: u.id, body: "my post" } });
    const data = await exportAccountData(u);
    expect(data.user.username).toBe("exporter");
    expect(data.user.posts).toHaveLength(1);
    expect(JSON.stringify(data)).not.toContain("scrypt$");
    expect(JSON.stringify(data)).not.toContain("tokenHash");
  });
});


describe("security regressions: recovery credentials", () => {
  beforeEach(resetDb);
  it("allows only one concurrent use of a password-reset token", async () => {
    const u = await createUser();
    await requestPasswordReset(u.email);
    const mail = await sentMail({ where: { to: u.email, kind: "password-reset" } });
    const results = await Promise.allSettled([
      resetPassword(tokenFrom(mail.text), "replacement password one"),
      resetPassword(tokenFrom(mail.text), "replacement password two"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });
  it("allows only one concurrent use of an email-verification token", async () => {
    const u = await createUser({ verified: false });
    const mail = await sentMail({ where: { to: u.email, kind: "verify-email" } });
    const results = await Promise.allSettled([verifyEmail(tokenFrom(mail.text)), verifyEmail(tokenFrom(mail.text))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
  it("invalidates old-address reset and verification links when email changes", async () => {
    const u = await createUser({ verified: false });
    await requestPasswordReset(u.email);
    const reset = await sentMail({ where: { to: u.email, kind: "password-reset" } });
    const verify = await sentMail({ where: { to: u.email, kind: "verify-email" } });
    await changeEmail(u, "new-address@example.test", "correct horse battery");
    await expect(resetPassword(tokenFrom(reset.text), "replacement password")).rejects.toThrow(/invalid/);
    await expect(verifyEmail(tokenFrom(verify.text))).rejects.toThrow(/invalid/);
    const fresh = await sentMail({ where: { to: "new-address@example.test", kind: "verify-email" } });
    await expect(verifyEmail(tokenFrom(fresh.text))).resolves.toBe(u.id);
  });
  it("invalidates pending reset links after an authenticated password change", async () => {
    const u = await createUser();
    await requestPasswordReset(u.email);
    const mail = await sentMail({ where: { to: u.email, kind: "password-reset" } });
    await changePassword(u, "correct horse battery", "replacement password", null);
    await expect(resetPassword(tokenFrom(mail.text), "attacker password")).rejects.toThrow(/invalid/);
  });
  it("rejects reset links issued before suspension", async () => {
    const u = await createUser();
    await requestPasswordReset(u.email);
    const mail = await sentMail({ where: { to: u.email, kind: "password-reset" } });
    await db.user.update({ where: { id: u.id }, data: { status: "SUSPENDED" } });
    await expect(resetPassword(tokenFrom(mail.text), "replacement password")).rejects.toThrow(/invalid/);
  });
});

describe("bot challenge (provider mocked)", () => {
  // Accepts the token "solved" for the expected form, like Turnstile's siteverify would.
  let verify: ReturnType<typeof vi.fn<ChallengeProvider["verify"]>>;
  beforeEach(async () => {
    await resetDb();
    verify = vi.fn<ChallengeProvider["verify"]>(async (token) => token === "solved");
    setChallengeProvider({ enabled: true, verify });
  });
  afterEach(() => setChallengeProvider(null));

  const challengeError = { code: "VALIDATION", fieldErrors: { challenge: expect.any(String) } };

  it("requires a solved challenge to sign up", async () => {
    const input = { displayName: "Bot", email: "bot@example.test", password: "correct horse battery" };
    await expect(signup(input, { ip: "4.4.4.4" })).rejects.toMatchObject(challengeError);
    await expect(signup(input, { ip: "4.4.4.4", challengeToken: "forged" })).rejects.toMatchObject(challengeError);
    expect(await db.user.count()).toBe(0);
    await expect(signup(input, { ip: "4.4.4.4", challengeToken: "solved" })).resolves.toMatchObject({ email: "bot@example.test" });
    expect(verify).toHaveBeenLastCalledWith("solved", { ip: "4.4.4.4", action: "signup" });
  });

  it("requires a solved challenge to request a password reset, the same way for unknown emails", async () => {
    const u = await createUser();
    for (const email of [u.email, "nobody@example.test"]) {
      await expect(requestPasswordReset(email, { ip: "5.5.5.5" })).rejects.toMatchObject({ ...challengeError, message: "Please complete the security check and try again." });
    }
    await drainJobs();
    expect(await db.emailOutbox.count({ where: { kind: "password-reset" } })).toBe(0);
    await requestPasswordReset(u.email, { ip: "5.5.5.5", challengeToken: "solved" });
    expect(await sentMail({ where: { to: u.email, kind: "password-reset" } })).toBeTruthy();
    expect(verify).toHaveBeenLastCalledWith("solved", { ip: "5.5.5.5", action: "password-reset" });
  });

  it("asks for the challenge after 3 failed sign-ins for one account from one address", async () => {
    const u = await createUser();
    for (let i = 0; i < 3; i++) {
      await expect(authenticate(u.email, "nope-nope-nope", { ip: "6.6.6.6" })).rejects.toThrow(/Incorrect/);
    }
    expect(verify).not.toHaveBeenCalled();
    // Even the right password needs the challenge now, so it can't be guessed by a bot.
    await expect(authenticate(u.email, "correct horse battery", { ip: "6.6.6.6" })).rejects.toMatchObject(challengeError);
    // Another address has its own count.
    await expect(authenticate(u.email, "correct horse battery", { ip: "6.6.6.7" })).resolves.toMatchObject({ id: u.id });
    await expect(authenticate(u.email, "correct horse battery", { ip: "6.6.6.6", challengeToken: "solved" })).resolves.toMatchObject({ id: u.id });
    expect(verify).toHaveBeenLastCalledWith("solved", { ip: "6.6.6.6", action: "login" });
    // A successful sign-in clears the count.
    await expect(authenticate(u.email, "nope-nope-nope", { ip: "6.6.6.6" })).rejects.toThrow(/Incorrect/);
  });

  it("asks unknown emails for the challenge just like real accounts", async () => {
    for (let i = 0; i < 3; i++) await authenticate("ghost@example.test", "nope-nope-nope", { ip: "7.7.7.7" }).catch(() => undefined);
    await expect(authenticate("ghost@example.test", "nope-nope-nope", { ip: "7.7.7.7" })).rejects.toMatchObject(challengeError);
    await expect(authenticate("ghost@example.test", "nope-nope-nope", { ip: "7.7.7.7", challengeToken: "solved" })).rejects.toThrow(/Incorrect/);
  });

  it("is skipped entirely when the challenge is off", async () => {
    setChallengeProvider(null); // the test environment sets no Turnstile keys
    const u = await createUser();
    for (let i = 0; i < 4; i++) await authenticate(u.email, "nope-nope-nope", { ip: "8.8.8.8" }).catch(() => undefined);
    await expect(authenticate(u.email, "correct horse battery", { ip: "8.8.8.8" })).resolves.toMatchObject({ id: u.id });
    await expect(requestPasswordReset(u.email, { ip: "8.8.8.8" })).resolves.toBeUndefined();
  });
});

describe("breached passwords (lookup mocked)", () => {
  const BREACHED = "password1234567";
  beforeEach(async () => {
    await resetDb();
    setBreachedPasswordCheck(async (pw) => pw === BREACHED);
  });
  afterEach(() => setBreachedPasswordCheck(async () => false));

  const breachError = { code: "VALIDATION", fieldErrors: { password: expect.stringMatching(/breach/) } };

  it("rejects a breached password at sign-up, without revealing whether the email is taken", async () => {
    const u = await createUser();
    await expect(signup({ displayName: "Eve", email: "eve@example.test", password: BREACHED })).rejects.toMatchObject(breachError);
    await expect(signup({ displayName: "Eve", email: u.email, password: BREACHED })).rejects.toMatchObject({ fieldErrors: { password: expect.any(String) } });
    expect(await db.user.findUnique({ where: { email: "eve@example.test" } })).toBeNull();
  });

  it("rejects a breached password on reset and keeps the link usable", async () => {
    const u = await createUser();
    await requestPasswordReset(u.email, { ip: "9.9.9.1" });
    const token = tokenFrom((await sentMail({ where: { to: u.email, kind: "password-reset" } })).text);
    await expect(resetPassword(token, BREACHED)).rejects.toMatchObject(breachError);
    await expect(resetPassword(token, "a brand new password")).resolves.toMatchObject({ id: u.id });
  });

  it("rejects a breached password on change", async () => {
    const u = await createUser();
    await expect(changePassword(u, "correct horse battery", BREACHED, null)).rejects.toMatchObject(breachError);
    await expect(authenticate(u.email, "correct horse battery", { ip: "9.9.9.2" })).resolves.toMatchObject({ id: u.id });
  });
});
