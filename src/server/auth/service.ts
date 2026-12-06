import "server-only";
import type { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import type { signupSchema } from "@/lib/validation";
import { db, type Tx } from "../db";
import { env, supportEmail } from "../env";
import { audit } from "../audit";
import { ConflictError, ForbiddenError, NotFoundError, RateLimitError, UnauthenticatedError, ValidationError, isUniqueViolation } from "../errors";
import { getDummyHash, hashPassword, randomToken, sha256, verifyPassword } from "../security/crypto";
import { RATE_RULES, backoffLimit, rateLimit, resetRateLimit } from "../security/rate-limit";
import { requireChallenge } from "../security/turnstile";
import { assertPasswordNotBreached } from "../security/pwned-passwords";
import { cancelQueuedEmails, queueEmail } from "../mail/outbox";
import { flushInlineJobs } from "../jobs/queue";
import { logger } from "../logger";
import { assertHandleAvailable } from "../handles";
import { recordFunnelEvent } from "../funnel";
import { eraseMedia, eraseTraces, releaseEngagement } from "./erasure";
import { USERNAME_FALLBACK, usernameBase } from "@/lib/slug";
import { MINIMUM_AGE, PRIVACY_VERSION, TERMS_VERSION, hasAcceptedCurrentTerms } from "@/lib/legal";
import { randomInt } from "node:crypto";
import { requirePassword } from "./password";
import { issueLoginChallenge } from "./two-factor";
import type { Actor, RequestContext, Viewer } from "./types";
import type { Locale } from "@/lib/i18n/locales";

// Serialize credential transitions, token issuance and status changes for the same account.
export async function lockCredentials(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}

/**
 * Whether `email` is held for another account's revert link: an address an account moved away from
 * stays reserved while its "this wasn't me" link can still restore it (an unused, unexpired
 * EMAIL_REVERT token, or a notice still waiting to be sent), so a hijacker can't squat it to block
 * the revert. Pass `exceptUserId` to ignore the account's own reservations.
 */
export async function isEmailReserved(client: Tx, email: string, exceptUserId?: string) {
  const other = exceptUserId ? { userId: { not: exceptUserId } } : {};
  const token = await client.authToken.findFirst({
    where: { type: "EMAIL_REVERT", email, usedAt: null, expiresAt: { gt: new Date() }, ...other },
    select: { id: true },
  });
  if (token) return true;
  const notice = await client.emailOutbox.findFirst({
    where: { kind: "email-change-notice", status: "QUEUED", to: { equals: email, mode: "insensitive" }, ...other },
    select: { id: true },
  });
  return !!notice;
}

/**
 * Drops a pending email change: its confirmation link stops working and unsent confirmation mail is
 * cancelled. Revert links to the previous address are kept. Call under lockCredentials.
 */
async function dropPendingEmailChange(tx: Tx, userId: string) {
  await tx.authToken.deleteMany({ where: { userId, type: "EMAIL_CHANGE", usedAt: null } });
  await cancelQueuedEmails(tx, userId, ["email-change-confirm", "email-in-use"]);
  await tx.user.update({ where: { id: userId }, data: { pendingEmail: null } });
}


// ───────────── Sign up ─────────────

type SignupInput = z.infer<typeof signupSchema> & {
  /** Explicit username (seed data, tests). Public sign-up leaves it out and one is generated. */
  username?: string;
};

const USERNAME_ATTEMPTS = 8;

/** Candidate usernames: the name itself first, then the name with a random 4-digit suffix. */
function usernameCandidate(base: string, attempt: number) {
  const bare = attempt === 0 && base !== USERNAME_FALLBACK; // a bare "member" handle would be meaningless
  return bare ? base : `${base}-${randomInt(1000, 10000)}`;
}

/**
 * Creates the account and queues its verification email, and returns the user. Never reveals whether
 * the address is registered: for a taken address it returns null after emailing the account holder
 * instead, so callers must give the same response either way. Both paths hash the password and write
 * an outbox email, so their timing stays alike.
 */
export async function signup(raw: SignupInput, ctx: RequestContext = {}) {
  // The age attestation is required of every caller, not only the form (LAUNCH-11). Checked before any
  // lookup, so the answer reveals nothing about the address.
  if (raw.ageConfirmed !== true) {
    throw new ValidationError("Please check the highlighted fields.", { ageConfirmed: `Confirm that you are at least ${MINIMUM_AGE} years old` });
  }
  // Without a trusted client address, fall back to a much larger site-wide budget.
  if (ctx.ip) await rateLimit("signup", ctx.ip);
  else await rateLimit("signup", "*", RATE_RULES.signupGlobal);
  await requireChallenge("signup", ctx);
  await assertPasswordNotBreached(raw.password);
  const email = raw.email.trim().toLowerCase();
  const chosen = raw.username?.trim().toLowerCase();
  const passwordHash = await hashPassword(raw.password);
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return notifySignupAttempt(existing.id, email, ctx);
  // A reserved address (an account's previous email, still revertible) gets the same answer. Its former
  // holder already has the revert link, so no further email is sent.
  if (await isEmailReserved(db, email)) return null;
  if (chosen) await assertHandleAvailable(chosen, "username");

  const base = usernameBase(raw.displayName);
  for (let attempt = 0; attempt < (chosen ? 1 : USERNAME_ATTEMPTS); attempt++) {
    const username = chosen ?? usernameCandidate(base, attempt);
    if (!chosen && (await db.handle.findUnique({ where: { handle: username }, select: { handle: true } }))) continue;
    try {
      const user = await db.$transaction(async (tx) => {
        // Signing up is accepting the current Terms and Privacy Policy (stated on the form), and
        // attesting the minimum age (the form's required checkbox) — recorded together.
        const now = new Date();
        const u = await tx.user.create({
          data: {
            email,
            username,
            passwordHash,
            termsVersion: TERMS_VERSION,
            termsAcceptedAt: now,
            privacyVersion: PRIVACY_VERSION,
            privacyAcceptedAt: now,
            ageConfirmedAt: now,
            ageConfirmedMinimum: MINIMUM_AGE,
            profile: { create: { displayName: raw.displayName, links: raw.links ?? [] } },
          },
        });
        await tx.handle.create({ data: { handle: username, userId: u.id } });
        // The verification email commits with the account; its token is issued when the job sends it.
        await queueEmail(tx, { kind: "verify-email", to: email, userId: u.id });
        return u;
      });
      await audit({ actorId: user.id, action: "auth.signup", entityType: "User", entityId: user.id, ip: ctx.ip });
      await recordFunnelEvent(user.id, "SIGNUP");
      await flushInlineJobs();
      return user;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Lost a race: on the email, treat it as a taken address; on the handle, try the next candidate.
      const taken = await db.user.findUnique({ where: { email }, select: { id: true } });
      if (taken) return notifySignupAttempt(taken.id, email, ctx);
      if (chosen) throw new ValidationError("Please check the highlighted fields.", { username: "That username is taken" });
    }
  }
  throw new ConflictError("We couldn't create your account right now. Please try again.");
}

/** At most one "someone tried to sign up with your address" email per account in this window. */
const SIGNUP_ATTEMPT_NOTICE_MS = 60 * 60 * 1000;

/** Emails the holder of a taken address that someone tried to sign up with it. Returns null for signup(). */
async function notifySignupAttempt(userId: string, email: string, ctx: RequestContext): Promise<null> {
  const queued = await db.$transaction(async (tx) => {
    await lockCredentials(tx, userId);
    const recent = await tx.emailOutbox.findFirst({
      where: { userId, kind: "signup-attempt", createdAt: { gt: new Date(Date.now() - SIGNUP_ATTEMPT_NOTICE_MS) } },
      select: { id: true },
    });
    if (recent) return false;
    await queueEmail(tx, { kind: "signup-attempt", to: email, userId });
    return true;
  });
  await audit({ action: "auth.signup_existing_email", entityType: "User", entityId: userId, metadata: { emailHash: sha256(email) }, ip: ctx.ip });
  if (queued) await flushInlineJobs();
  return null;
}

/** Whether the account has never signed in, i.e. it is confirming the address it signed up with. */
export async function isNewAccount(userId: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { lastLoginAt: true } });
  return !!user && !user.lastLoginAt;
}

// ───────────── Login / sessions ─────────────

/** Per-account login backoff: 30s after the free attempts, doubling up to 1 hour. */
const LOGIN_BACKOFF = { baseSec: 30, maxSec: 60 * 60 };
/**
 * Failed sign-ins from one address for one account (within the `login` window) before the bot
 * challenge is required. The `login` counter is cleared by a successful sign-in, so it counts failures.
 */
export const LOGIN_FAILURES_BEFORE_CHALLENGE = 3;

export async function authenticate(email: string, password: string, ctx: RequestContext = {}) {
  const account = email.trim().toLowerCase();
  const subject = `${account}|${ctx.ip ?? "unknown"}`;
  const attempts = await rateLimit("login", subject);
  // Checked before the account backoff, so unsolved attempts don't add to the owner's backoff. Depends
  // only on the typed address and the client address, so it reveals nothing about the account.
  if (attempts > LOGIN_FAILURES_BEFORE_CHALLENGE) await requireChallenge("login", ctx);
  // Keyed on the address (not the user) so unknown emails behave the same; no IP involved.
  const remaining = await backoffLimit("loginAccount", account, LOGIN_BACKOFF).catch((e: unknown) => {
    if (e instanceof RateLimitError) logger.warn("auth.login_throttled", { emailHash: sha256(account) });
    throw e;
  });
  const user = await db.user.findUnique({ where: { email: account }, include: { profile: true, twoFactor: { select: { enabledAt: true } } } });
  if (!user || !user.passwordHash || user.status === "DELETED") {
    await verifyPassword(password, await getDummyHash());
    await audit({ action: "auth.login_failed", entityType: "User", metadata: { emailHash: sha256(account) }, ip: ctx.ip });
    throw new ValidationError("Incorrect email or password.");
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    await audit({ actorId: user.id, action: "auth.login_failed", entityType: "User", entityId: user.id, ip: ctx.ip });
    // Once per streak (the counter only passes zero once). Queued off the response path so known
    // and unknown emails keep the same timing; the worker sends it. The transaction keeps the outbox
    // row and its job together.
    if (remaining === 0) {
      void db
        .$transaction((tx) => queueEmail(tx, { kind: "failed-logins", to: user.email, userId: user.id }))
        .then(() => flushInlineJobs())
        .catch((err) => logger.error("mail.failed_logins", { err }));
    }
    throw new ValidationError("Incorrect email or password.");
  }
  if (user.status === "SUSPENDED") throw new ForbiddenError(`This account has been suspended. Contact support at ${supportEmail()} if you think this is a mistake.`);
  await resetRateLimit("login", subject);
  await resetRateLimit("loginAccount", account);
  // With two-factor on, the password only opens the second step (its own per-account limit applies there);
  // the sign-in's effects (cancelling a pending deletion, reactivating) wait for the code.
  if (user.twoFactor?.enabledAt) {
    const challenge = await issueLoginChallenge(user.id);
    await audit({ actorId: user.id, action: "auth.two_factor_challenged", entityType: "User", entityId: user.id, ip: ctx.ip });
    return { user, twoFactorChallenge: challenge };
  }
  await completeSignIn(user.id, ctx);
  return { user, twoFactorChallenge: null };
}

/**
 * The effects of a successful sign-in, once every factor is accepted (the password, or the password and
 * a second factor via completeLoginChallenge). Re-reads the account under its lock: the erasure task (or a
 * moderator) may have changed it since. Signing in during the deletion grace period keeps the account,
 * and a deactivated account becomes active again, in the same transaction.
 */
export async function completeSignIn(userId: string, ctx: RequestContext = {}, loginMetadata?: Prisma.InputJsonValue) {
  const outcome = await db.$transaction(async (tx) => {
    await lockCredentials(tx, userId);
    const current = await tx.user.findUnique({ where: { id: userId }, select: { status: true, email: true, deletionScheduledFor: true } });
    if (!current || current.status === "DELETED") return "gone" as const;
    if (current.status === "SUSPENDED") return "suspended" as const;
    const deletionCancelled = await clearPendingDeletion(tx, userId);
    if (deletionCancelled) await queueEmail(tx, { kind: "deletion-cancelled", to: current.email, userId });
    const { count } = await tx.user.updateMany({ where: { id: userId, status: "DEACTIVATED" }, data: { status: "ACTIVE" } });
    await tx.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
    return { deletionCancelled, reactivated: count > 0 };
  });
  if (outcome === "gone") throw new ValidationError("Incorrect email or password.");
  if (outcome === "suspended") throw new ForbiddenError(`This account has been suspended. Contact support at ${supportEmail()} if you think this is a mistake.`);
  if (outcome.deletionCancelled) {
    await audit({ actorId: userId, action: "auth.deletion_cancelled", entityType: "User", entityId: userId, metadata: { via: "login" }, ip: ctx.ip });
  }
  if (outcome.reactivated) await audit({ actorId: userId, action: "auth.reactivated", entityType: "User", entityId: userId, ip: ctx.ip });
  await audit({ actorId: userId, action: "auth.login", entityType: "User", entityId: userId, ...(loginMetadata !== undefined ? { metadata: loginMetadata } : {}), ip: ctx.ip });
  if (outcome.deletionCancelled) await flushInlineJobs();
}

const DAY_MS = 86400 * 1000;
/** Activity is written back (lastSeenAt and the sliding expiry) at most this often. */
const SESSION_TOUCH_MS = 10 * 60 * 1000;

/** When a session expires: SESSION_IDLE_DAYS after its last use, never later than SESSION_TTL_DAYS after it started. */
export function sessionExpiry(createdAt: Date, lastSeenAt: Date) {
  const { SESSION_IDLE_DAYS, SESSION_TTL_DAYS } = env();
  const idle = lastSeenAt.getTime() + SESSION_IDLE_DAYS * DAY_MS;
  const absolute = createdAt.getTime() + SESSION_TTL_DAYS * DAY_MS;
  return { expiresAt: new Date(Math.min(idle, absolute)), absoluteExpiresAt: new Date(absolute) };
}

/**
 * Starts a session right after a password check. `previousToken` is the session cookie this browser
 * already carried: it is deleted in the same transaction, so signing in again (or as someone else)
 * never leaves the old session usable. `twoFactorVerified`: the sign-in included a second factor, so
 * staff tools are open for a few minutes. `adoptLocale`: the language this browser was showing
 * (I18N-07, #243); a member with no saved language keeps it, so the notifications and emails written
 * for them later (in `User.locale`) match what they saw. A saved language always wins.
 */
export async function createSession(
  userId: string,
  ctx: RequestContext = {},
  opts: { twoFactorVerified?: boolean | undefined; previousToken?: string | null | undefined; adoptLocale?: Locale | null | undefined } = {},
) {
  const token = randomToken(32);
  const now = new Date();
  const { expiresAt, absoluteExpiresAt } = sessionExpiry(now, now);
  const session = await db.$transaction(async (tx) => {
    if (opts.previousToken) await tx.session.deleteMany({ where: { tokenHash: sha256(opts.previousToken) } });
    const created = await tx.session.create({
      data: {
        userId,
        tokenHash: sha256(token),
        createdAt: now,
        lastSeenAt: now,
        expiresAt,
        ip: ctx.ip?.slice(0, 64) ?? null,
        userAgent: ctx.userAgent?.slice(0, 300) ?? null,
        twoFactorVerifiedAt: opts.twoFactorVerified ? now : null,
      },
      // The saved interface language, so signing in can restore it in this browser (startSession).
      select: { id: true, user: { select: { locale: true } } },
    });
    if (created.user.locale === null && opts.adoptLocale) {
      // Only while still unset, so a choice saved meanwhile on another device is never overwritten.
      const adopted = await tx.user.updateMany({ where: { id: userId, locale: null }, data: { locale: opts.adoptLocale } });
      if (adopted.count === 1) return { ...created, user: { locale: opts.adoptLocale as string | null } };
    }
    return created;
  });
  // The cookie may live until the absolute cap; the server enforces the idle timeout.
  return { id: session.id, token, expiresAt, cookieExpiresAt: absoluteExpiresAt, locale: session.user.locale };
}

/** The session behind a cookie, by id (never the token). */
export type SessionInfo = { id: string };

/** Resolves a raw session token to its session and viewer, or null if invalid/expired/inactive. */
export async function resolveSession(token: string): Promise<{ session: SessionInfo; viewer: Viewer } | null> {
  const session = await db.session.findUnique({
    where: { tokenHash: sha256(token) },
    select: {
      id: true,
      createdAt: true,
      expiresAt: true,
      lastSeenAt: true,
      twoFactorVerifiedAt: true,
      user: {
        select: {
          id: true, email: true, username: true, role: true, status: true, emailVerifiedAt: true, locale: true,
          profile: { select: { displayName: true, avatarKey: true, avatarArt: true, headline: true } },
          twoFactor: { select: { enabledAt: true } },
        },
      },
    },
  });
  const now = new Date();
  if (!session || session.expiresAt <= now) return null;
  const u = session.user;
  if (u.status !== "ACTIVE") return null;
  // Sliding expiry: record activity at most every 10 minutes, pushing the idle deadline forward.
  if (now.getTime() - session.lastSeenAt.getTime() > SESSION_TOUCH_MS) {
    const { expiresAt } = sessionExpiry(session.createdAt, now);
    await db.session.update({ where: { id: session.id }, data: { lastSeenAt: now, expiresAt } }).catch(() => undefined);
  }
  const twoFactorEnabled = !!u.twoFactor?.enabledAt;
  return {
    session: { id: session.id },
    viewer: {
      id: u.id,
      email: u.email,
      username: u.username,
      role: u.role,
      status: u.status,
      emailVerified: !!u.emailVerifiedAt,
      displayName: u.profile?.displayName ?? u.username,
      avatarKey: u.profile?.avatarKey ?? null,
      avatarArt: u.profile?.avatarArt ?? null,
      headline: u.profile?.headline ?? null,
      twoFactorEnabled,
      twoFactorVerifiedAt: twoFactorEnabled ? session.twoFactorVerifiedAt : null,
      locale: u.locale,
    },
  };
}

/** Resolves a raw session token to the viewer, or null if invalid/expired/inactive. */
export async function viewerFromSessionToken(token: string): Promise<Viewer | null> {
  return (await resolveSession(token))?.viewer ?? null;
}

export async function deleteSessionByToken(token: string) {
  await db.session.deleteMany({ where: { tokenHash: sha256(token) } });
}

export async function listSessions(actor: Actor) {
  return db.session.findMany({
    where: { userId: actor.id, expiresAt: { gt: new Date() } },
    select: { id: true, createdAt: true, lastSeenAt: true, ip: true, userAgent: true, tokenHash: true },
    orderBy: { lastSeenAt: "desc" },
  });
}

export async function revokeSession(actor: Actor, sessionId: string) {
  await db.session.deleteMany({ where: { id: sessionId, userId: actor.id } });
  await audit({ actorId: actor.id, action: "auth.session_revoked", entityType: "Session", entityId: sessionId });
}

/**
 * Signs the user out everywhere except `keepSessionId` (the session making the change), or
 * everywhere when it is null. Call it after every credential or privilege change.
 */
export async function revokeOtherSessions(userId: string, keepSessionId: string | null, tx: Tx = db) {
  await tx.session.deleteMany({ where: { userId, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) } });
}

/**
 * Signs every member out, staff included: the incident-response "sign out everyone" step
 * (docs/ops/incident-response.md). Run it from the CLI (`npm run security:sign-out-everyone`), never
 * from a request: it is meant to work when the app's own admin surface may be compromised.
 * Deletes every session and writes one audit entry (`auth.sessions_revoked_all`, no actor, with
 * the count, the reason and the operator) in the same transaction. Returns the number deleted.
 */
export async function revokeAllSessions(opts: { reason: string; operator: string }) {
  const reason = opts.reason.trim().slice(0, 500);
  const operator = opts.operator.trim().slice(0, 100);
  if (!reason) throw new ValidationError("Give a reason; it goes into the audit log.");
  if (!operator) throw new ValidationError("Say who is running this; it goes into the audit log.");
  const count = await db.$transaction(async (tx) => {
    const { count } = await tx.session.deleteMany({});
    await audit(
      { actorId: null, action: "auth.sessions_revoked_all", entityType: "Session", metadata: { count, reason, operator }, requestId: null, userAgent: null },
      tx,
    );
    return count;
  });
  logger.warn("auth.sessions_revoked_all", { count, operator });
  return count;
}

// ───────────── Email verification ─────────────

/**
 * Queues a new verification email. Earlier links stop working and earlier unsent verification emails
 * are cancelled; the new token is issued when the job sends the email.
 */
export async function issueEmailVerification(userId: string) {
  const queued = await db.$transaction(async (tx) => {
    await lockCredentials(tx, userId);
    const current = await tx.user.findUnique({ where: { id: userId }, select: { email: true, emailVerifiedAt: true, status: true } });
    if (!current || current.emailVerifiedAt || current.status === "DELETED") return false;
    await tx.authToken.deleteMany({ where: { userId, type: "EMAIL_VERIFY", usedAt: null } });
    await cancelQueuedEmails(tx, userId, ["verify-email"]);
    await queueEmail(tx, { kind: "verify-email", to: current.email, userId });
    return true;
  });
  if (queued) await flushInlineJobs();
}

export async function resendVerification(actor: Actor) {
  await rateLimit("verifyEmail", actor.id);
  await issueEmailVerification(actor.id);
}

export async function verifyEmail(token: string) {
  const record = await db.authToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!record || record.type !== "EMAIL_VERIFY" || record.usedAt || record.expiresAt < new Date()) {
    throw new NotFoundError("This verification link is invalid or has expired.");
  }
  await db.$transaction(async (tx) => {
    await lockCredentials(tx, record.userId);
    const consumed = await tx.authToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) throw new NotFoundError("This verification link is invalid or has expired.");
    await tx.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } });
  });
  await audit({ actorId: record.userId, action: "auth.email_verified", entityType: "User", entityId: record.userId });
  await recordFunnelEvent(record.userId, "EMAIL_VERIFIED");
  return record.userId;
}

// ───────────── Password reset / change ─────────────

/** Always resolves without revealing whether the email exists. */
export async function requestPasswordReset(rawEmail: string, ctx: RequestContext = {}) {
  const email = rawEmail.trim().toLowerCase();
  if (ctx.ip) await rateLimit("passwordReset", `${email}|${ctx.ip}`);
  else await rateLimit("passwordReset", `${email}|*`, RATE_RULES.passwordResetAddress);
  await requireChallenge("password-reset", ctx);
  const user = await db.user.findUnique({ where: { email }, select: { id: true, status: true } });
  if (!user || user.status === "DELETED" || user.status === "SUSPENDED") return;
  const queued = await db.$transaction(async (tx) => {
    await lockCredentials(tx, user.id);
    const current = await tx.user.findUnique({ where: { id: user.id }, select: { email: true, status: true } });
    if (!current || current.email !== email || current.status === "DELETED" || current.status === "SUSPENDED") return false;
    // A new request supersedes earlier links (sent or not); the token is issued when the job sends the email.
    await tx.authToken.deleteMany({ where: { userId: user.id, type: "PASSWORD_RESET", usedAt: null } });
    await cancelQueuedEmails(tx, user.id, ["password-reset"]);
    await queueEmail(tx, { kind: "password-reset", to: email, userId: user.id });
    return true;
  });
  if (!queued) return;
  await audit({ actorId: user.id, action: "auth.password_reset_requested", entityType: "User", entityId: user.id, ip: ctx.ip });
  await flushInlineJobs();
}

export async function resetPassword(token: string, password: string, ctx: RequestContext = {}) {
  const record = await db.authToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!record || record.type !== "PASSWORD_RESET" || record.usedAt || record.expiresAt < new Date()) {
    throw new ValidationError("This reset link is invalid or has expired. Request a new one.");
  }
  await assertPasswordNotBreached(password);
  const passwordHash = await hashPassword(password);
  // Resetting via an emailed link also proves ownership of the address.
  const user = await db.$transaction(async (tx) => {
    await lockCredentials(tx, record.userId);
    const consumed = await tx.authToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() }, user: { status: { in: ["ACTIVE", "DEACTIVATED"] } } },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) throw new ValidationError("This reset link is invalid or has expired. Request a new one.");
    await tx.session.deleteMany({ where: { userId: record.userId } });
    await tx.authToken.deleteMany({ where: { userId: record.userId, type: "TWO_FACTOR_LOGIN" } });
    await dropPendingEmailChange(tx, record.userId);
    const updated = await tx.user.update({
      where: { id: record.userId },
      data: { passwordHash, emailVerifiedAt: new Date() },
      include: { profile: true, twoFactor: { select: { enabledAt: true } } },
    });
    // The address is now verified and the reset done: links still waiting to be sent are moot.
    await cancelQueuedEmails(tx, record.userId, ["password-reset", "verify-email"]);
    await queueEmail(tx, { kind: "password-changed", to: updated.email, userId: updated.id });
    return updated;
  });
  // The owner proved control of the address: lift any sign-in and code backoff built up by others.
  await resetRateLimit("loginAccount", user.email);
  await resetRateLimit("twoFactor", user.id);
  await audit({ actorId: user.id, action: "auth.password_reset", entityType: "User", entityId: user.id, ip: ctx.ip });
  await recordFunnelEvent(user.id, "EMAIL_VERIFIED"); // the emailed link verified the address
  await flushInlineJobs();
  return user;
}

/**
 * `keepSessionId` is the session making the change: it stays signed in (the caller rotates it),
 * every other session of the account is revoked. Null revokes them all.
 */
export async function changePassword(actor: Actor, currentPassword: string, password: string, keepSessionId: string | null) {
  await rateLimit("login", `change-password|${actor.id}`);
  await requirePassword(actor, currentPassword);
  await assertPasswordNotBreached(password);
  const passwordHash = await hashPassword(password);
  const user = await db.$transaction(async (tx) => {
    await lockCredentials(tx, actor.id);
    await tx.authToken.deleteMany({ where: { userId: actor.id, type: { in: ["PASSWORD_RESET", "TWO_FACTOR_LOGIN"] } } });
    await cancelQueuedEmails(tx, actor.id, ["password-reset"]);
    // A pending email change was authorized with the old password: it must be requested again.
    await dropPendingEmailChange(tx, actor.id);
    const updated = await tx.user.update({ where: { id: actor.id }, data: { passwordHash }, select: { email: true } });
    await revokeOtherSessions(actor.id, keepSessionId, tx);
    await queueEmail(tx, { kind: "password-changed", to: updated.email, userId: actor.id });
    return updated;
  });
  await resetRateLimit("loginAccount", user.email);
  await resetRateLimit("twoFactor", actor.id);
  await audit({ actorId: actor.id, action: "auth.password_changed", entityType: "User", entityId: actor.id });
  await flushInlineJobs();
}

// ───────────── Email change ─────────────

/**
 * Requests an email change. Nothing changes yet: the new address is stored as pending and gets a
 * confirmation link (EMAIL_CHANGE), and the current address gets a notice with a link to undo it
 * (EMAIL_REVERT). Both tokens are issued when the job sends the email. A new request replaces the
 * pending one. Whether the new address already has an account is not revealed: the requester sees the
 * same outcome, and that address gets a heads-up instead of a link.
 */
export async function changeEmail(actor: Actor, rawEmail: string, currentPassword: string, ctx: RequestContext = {}) {
  await rateLimit("emailChange", actor.id);
  await requirePassword(actor, currentPassword);
  const email = rawEmail.trim().toLowerCase();
  await db.$transaction(async (tx) => {
    await lockCredentials(tx, actor.id);
    const current = await tx.user.findUnique({ where: { id: actor.id }, select: { email: true, status: true } });
    if (!current || current.status !== "ACTIVE") throw new UnauthenticatedError();
    if (current.email.toLowerCase() === email) {
      throw new ValidationError("Please check the highlighted fields.", { email: "This is already your email" });
    }
    const taken = (await tx.user.findUnique({ where: { email }, select: { id: true } })) || (await isEmailReserved(tx, email, actor.id));
    await dropPendingEmailChange(tx, actor.id);
    await tx.user.update({ where: { id: actor.id }, data: { pendingEmail: email } });
    await queueEmail(tx, { kind: taken ? "email-in-use" : "email-change-confirm", to: email, userId: actor.id });
    await queueEmail(tx, { kind: "email-change-notice", to: current.email, userId: actor.id });
  });
  await audit({
    actorId: actor.id, action: "auth.email_change_requested", entityType: "User", entityId: actor.id,
    metadata: { emailHash: sha256(email) }, ip: ctx.ip,
  });
  await flushInlineJobs();
}

/** The address waiting for confirmation, if any. */
export async function getPendingEmail(actor: Actor) {
  const user = await db.user.findUnique({ where: { id: actor.id }, select: { pendingEmail: true } });
  return user?.pendingEmail ?? null;
}

export async function cancelEmailChange(actor: Actor) {
  await db.$transaction(async (tx) => {
    await lockCredentials(tx, actor.id);
    await dropPendingEmailChange(tx, actor.id);
  });
  await audit({ actorId: actor.id, action: "auth.email_change_cancelled", entityType: "User", entityId: actor.id });
}

const EMAIL_TAKEN = "This email is already used by another account.";

/**
 * Applies a pending email change from the link sent to the new address. Links for the previous
 * address stop working and every other session is signed out (`currentSessionToken`, the browser
 * confirming, stays signed in if it is this account's). Revert links stay valid.
 */
export async function confirmEmailChange(token: string, currentSessionToken: string | null = null, ctx: RequestContext = {}) {
  const invalid = () => new NotFoundError("This confirmation link is invalid or has expired.");
  const record = await db.authToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!record || record.type !== "EMAIL_CHANGE" || !record.email || record.usedAt || record.expiresAt < new Date()) throw invalid();
  const { userId } = record;
  const email = record.email.toLowerCase();
  let outcome: { previous: string } | "taken";
  try {
    outcome = await db.$transaction(async (tx) => {
      await lockCredentials(tx, userId);
      const consumed = await tx.authToken.updateMany({
        where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1) throw invalid();
      const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, pendingEmail: true, status: true } });
      // Only the latest request counts (a newer one, a cancel or a password change drops it).
      if (!user || user.status === "DELETED" || user.status === "SUSPENDED" || user.pendingEmail?.toLowerCase() !== email) throw invalid();
      // The address may have been registered since the request. The confirmer controls it, so saying so reveals nothing.
      if ((await tx.user.findFirst({ where: { email, id: { not: userId } }, select: { id: true } })) || (await isEmailReserved(tx, email, userId))) {
        await dropPendingEmailChange(tx, userId);
        return "taken" as const;
      }
      await tx.authToken.deleteMany({ where: { userId, usedAt: null, type: { not: "EMAIL_REVERT" } } });
      await cancelQueuedEmails(tx, userId, ["verify-email", "password-reset", "email-change-confirm", "email-in-use"]);
      await tx.user.update({ where: { id: userId }, data: { email, pendingEmail: null, emailVerifiedAt: new Date() } });
      await tx.session.deleteMany({
        where: { userId, ...(currentSessionToken ? { tokenHash: { not: sha256(currentSessionToken) } } : {}) },
      });
      return { previous: user.email };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(EMAIL_TAKEN);
    throw e;
  }
  if (outcome === "taken") throw new ConflictError(EMAIL_TAKEN);
  await audit({
    actorId: userId, action: "auth.email_changed", entityType: "User", entityId: userId,
    metadata: { previousEmailHash: sha256(outcome.previous), emailHash: sha256(email) }, ip: ctx.ip,
  });
  return userId;
}

const restoreTaken = () => `This address now belongs to another account, so it can't be restored. Please contact support at ${supportEmail()}.`;

/**
 * "This wasn't me", from the notice sent to the previous address: cancels the pending change or, if
 * it was already confirmed, restores the previous address. Whoever made the request knew the password,
 * so every session is signed out, every link is revoked, the password is cleared and a reset link goes
 * to the restored address. Returns that address.
 */
export async function revertEmailChange(token: string, ctx: RequestContext = {}) {
  const invalid = () => new NotFoundError("This link is invalid or has expired.");
  const record = await db.authToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!record || record.type !== "EMAIL_REVERT" || !record.email || record.usedAt || record.expiresAt < new Date()) throw invalid();
  const { userId } = record;
  const restore = record.email.toLowerCase();
  let outcome: { from: string; twoFactorRemoved: boolean } | "taken";
  try {
    outcome = await db.$transaction(async (tx) => {
      await lockCredentials(tx, userId);
      const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, status: true } });
      if (!user || user.status === "DELETED") throw invalid();
      await tx.session.deleteMany({ where: { userId } });
      const moved = user.email.toLowerCase() !== restore;
      if (moved && (await tx.user.findFirst({ where: { email: restore, id: { not: userId } }, select: { id: true } }))) {
        // The address is reserved while this link works, so this only happens if it was registered
        // before the reservation existed. Still stop any change in progress and sign everyone out, but
        // keep the link usable so the owner can retry once support has freed the address.
        await dropPendingEmailChange(tx, userId);
        // Signing everyone out includes sign-ins waiting for their second factor.
        await tx.authToken.deleteMany({ where: { userId, type: "TWO_FACTOR_LOGIN" } });
        return "taken" as const;
      }
      const consumed = await tx.authToken.updateMany({
        where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1) throw invalid();
      await tx.authToken.deleteMany({ where: { userId } });
      // Whoever changed the email may also have bound their own authenticator, which would lock the owner
      // out after the password reset below. A revert always turns two-factor off; the owner can enrol again.
      const twoFactorRemoved = (await tx.twoFactor.deleteMany({ where: { userId } })).count > 0;
      await tx.recoveryCode.deleteMany({ where: { userId } });
      await cancelQueuedEmails(tx, userId, ["verify-email", "password-reset", "email-change-confirm", "email-in-use", "email-change-notice"]);
      await tx.user.update({
        where: { id: userId },
        data: { email: restore, pendingEmail: null, emailVerifiedAt: new Date(), passwordHash: null },
      });
      await queueEmail(tx, { kind: "password-reset", to: restore, userId });
      // Tell the address the account was taken back from that it no longer has access.
      if (moved) await queueEmail(tx, { kind: "email-change-reverted", to: user.email, userId });
      return { from: user.email, twoFactorRemoved };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(restoreTaken());
    throw e;
  }
  if (outcome === "taken") throw new ConflictError(restoreTaken());
  await resetRateLimit("loginAccount", restore);
  await resetRateLimit("twoFactor", userId);
  await audit({
    actorId: userId, action: "auth.email_change_reverted", entityType: "User", entityId: userId,
    metadata: { fromEmailHash: sha256(outcome.from), emailHash: sha256(restore), twoFactorRemoved: outcome.twoFactorRemoved }, ip: ctx.ip,
  });
  if (outcome.twoFactorRemoved) {
    await audit({ actorId: userId, action: "auth.two_factor_disabled", entityType: "User", entityId: userId, metadata: { reason: "email_change_reverted" }, ip: ctx.ip });
  }
  await flushInlineJobs();
  return restore;
}

// ───────────── Deactivation & deletion (GDPR) ─────────────

export async function deactivateAccount(actor: Actor, currentPassword: string) {
  await requirePassword(actor, currentPassword);
  await db.$transaction([
    db.user.update({ where: { id: actor.id }, data: { status: "DEACTIVATED" } }),
    db.session.deleteMany({ where: { userId: actor.id } }),
  ]);
  await audit({ actorId: actor.id, action: "auth.deactivated", entityType: "User", entityId: actor.id });
}

/**
 * Deleting an account takes two steps. The member's request (requestAccountDeletion) deactivates it
 * and schedules the erasure ACCOUNT_DELETION_GRACE_DAYS later; until then, signing in or the emailed
 * link (cancelAccountDeletion) restores it. Then the `erase-deleted-accounts` task erases it.
 */
export async function requestAccountDeletion(actor: Actor, currentPassword: string, now = new Date()) {
  await requirePassword(actor, currentPassword);
  const scheduledFor = new Date(now.getTime() + env().ACCOUNT_DELETION_GRACE_DAYS * 86400 * 1000);
  await db.$transaction(async (tx) => {
    await lockCredentials(tx, actor.id);
    const { email } = await tx.user.update({
      where: { id: actor.id },
      data: { status: "DEACTIVATED", deletionScheduledFor: scheduledFor },
      select: { email: true },
    });
    await tx.session.deleteMany({ where: { userId: actor.id } });
    // A pending email change would move the account away from the address the restore link goes to.
    await dropPendingEmailChange(tx, actor.id);
    await tx.authToken.deleteMany({ where: { userId: actor.id, type: "ACCOUNT_RESTORE" } });
    await cancelQueuedEmails(tx, actor.id, ["account-deletion"]);
    // The restore link is issued when the job sends the email, and expires with the grace period.
    await queueEmail(tx, { kind: "account-deletion", to: email, userId: actor.id });
  });
  await audit({ actorId: actor.id, action: "auth.deletion_requested", entityType: "User", entityId: actor.id, metadata: { scheduledFor: scheduledFor.toISOString() } });
  await flushInlineJobs();
  return { scheduledFor };
}

/** Restores an account pending deletion with the emailed link. The member then signs in as usual. */
export async function cancelAccountDeletion(token: string, ctx: RequestContext = {}) {
  const invalid = () => new NotFoundError("This link is invalid or has expired.");
  const record = await db.authToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!record || record.type !== "ACCOUNT_RESTORE" || record.usedAt || record.expiresAt < new Date()) throw invalid();
  // One transaction under the account's lock (the lock eraseAccount takes): the token is consumed and
  // the deletion cancelled together, or neither happens if the account was erased meanwhile.
  const restored = await db.$transaction(async (tx) => {
    await lockCredentials(tx, record.userId);
    const now = new Date();
    const { count } = await tx.authToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: now }, user: { deletionScheduledFor: { gt: now }, status: { not: "DELETED" } } },
      data: { usedAt: now },
    });
    if (count !== 1 || !(await clearPendingDeletion(tx, record.userId))) return false;
    await tx.user.updateMany({ where: { id: record.userId, status: "DEACTIVATED" }, data: { status: "ACTIVE" } });
    return true;
  });
  if (!restored) throw invalid();
  await audit({ actorId: record.userId, action: "auth.deletion_cancelled", entityType: "User", entityId: record.userId, metadata: { via: "link" }, ip: ctx.ip });
  return record.userId;
}

/**
 * Clears a pending deletion, voiding its restore links and unsent deletion email. Call it under the
 * account's lock; the caller reactivates the account. False when no deletion was pending (or the
 * account is already erased).
 */
async function clearPendingDeletion(tx: Tx, userId: string) {
  const { count } = await tx.user.updateMany({ where: { id: userId, deletionScheduledFor: { not: null }, status: { not: "DELETED" } }, data: { deletionScheduledFor: null } });
  if (count === 0) return false;
  await tx.authToken.deleteMany({ where: { userId, type: "ACCOUNT_RESTORE", usedAt: null } });
  await cancelQueuedEmails(tx, userId, ["account-deletion"]);
  return true;
}

/** Accounts erased per `erase-deleted-accounts` run; the next run takes the rest. */
const ERASE_BATCH = 50;

/** The `erase-deleted-accounts` task: erases accounts whose grace period has ended, oldest first. */
export async function eraseDueAccounts(now = new Date(), limit = ERASE_BATCH) {
  const due = await db.user.findMany({
    where: { deletionScheduledFor: { lte: now }, status: { not: "DELETED" } },
    select: { id: true },
    orderBy: { deletionScheduledFor: "asc" },
    take: limit,
  });
  let erased = 0;
  for (const { id } of due) if (await eraseAccount(id, now)) erased++;
  return { erased };
}

/**
 * Right to erasure, once the grace period has ended: removes personal data and authored content,
 * releases handle and email, and hands over (or archives) entities the user solely owned. The user
 * row is kept as an anonymous tombstone so foreign keys in other people's history stay valid.
 * Re-checked under the account's lock, so a deletion cancelled meanwhile is left alone (returns false).
 */
export async function eraseAccount(userId: string, now = new Date()) {
  const erased = await db.$transaction(async (tx) => {
    // Uploads and likes in flight wait for this (see assertNotDeletedUnderLock) and then fail.
    await lockCredentials(tx, userId);
    const due = await tx.user.count({ where: { id: userId, deletionScheduledFor: { lte: now }, status: { not: "DELETED" } } });
    if (due === 0) return false;
    // Projects/orgs: transfer ownership to another admin when possible, otherwise archive privately.
    const ownedProjects = await tx.projectMember.findMany({ where: { userId, role: "OWNER" }, select: { projectId: true } });
    for (const { projectId } of ownedProjects) {
      const heir = await tx.projectMember.findFirst({
        where: { projectId, userId: { not: userId }, role: { in: ["OWNER", "ADMIN"] } },
        orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
      });
      if (heir) await tx.projectMember.update({ where: { projectId_userId: { projectId, userId: heir.userId } }, data: { role: "OWNER" } });
      else await tx.project.update({ where: { id: projectId }, data: { status: "ARCHIVED", visibility: "PRIVATE" } });
    }
    const ownedOrgs = await tx.organizationMember.findMany({ where: { userId, role: "OWNER" }, select: { organizationId: true } });
    for (const { organizationId } of ownedOrgs) {
      const heir = await tx.organizationMember.findFirst({
        where: { organizationId, userId: { not: userId }, role: { in: ["OWNER", "ADMIN"] } },
        orderBy: [{ role: "asc" }, { createdAt: "asc" }],
      });
      if (heir) await tx.organizationMember.update({ where: { organizationId_userId: { organizationId, userId: heir.userId } }, data: { role: "OWNER" } });
      else await tx.organization.update({ where: { id: organizationId }, data: { status: "ARCHIVED" } });
    }
    // Counters of surviving posts stay right. Posts made as an org or project stay with it, on the tombstone.
    await releaseEngagement(tx, userId);
    // Personal content and relationships.
    await tx.post.deleteMany({ where: { authorId: userId, organizationId: null, projectId: null } });
    await tx.comment.deleteMany({ where: { authorId: userId } });
    await tx.message.deleteMany({ where: { senderId: userId } });
    await tx.conversationParticipant.deleteMany({ where: { userId } });
    await tx.application.deleteMany({ where: { applicantId: userId } });
    await tx.reaction.deleteMany({ where: { userId } });
    await tx.savedPost.deleteMany({ where: { userId } });
    await tx.follow.deleteMany({ where: { OR: [{ followerId: userId }, { userId }] } });
    await tx.connection.deleteMany({ where: { OR: [{ userAId: userId }, { userBId: userId }] } });
    await tx.block.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
    await tx.projectMember.deleteMany({ where: { userId } });
    await tx.organizationMember.deleteMany({ where: { userId } });
    await tx.invitation.deleteMany({ where: { inviteeId: userId } });
    await tx.notification.deleteMany({ where: { userId } });
    await tx.userTag.deleteMany({ where: { userId } });
    await tx.opportunityMatchScore.deleteMany({ where: { userId } });
    await tx.experience.deleteMany({ where: { userId } });
    await tx.education.deleteMany({ where: { userId } });
    await tx.session.deleteMany({ where: { userId } });
    await tx.authToken.deleteMany({ where: { userId } });
    await tx.externalAccount.deleteMany({ where: { userId } });
    await tx.twoFactor.deleteMany({ where: { userId } });
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.notificationPreference.deleteMany({ where: { userId } });
    await tx.funnelEvent.deleteMany({ where: { userId } });
    await tx.profile.deleteMany({ where: { userId } });
    await tx.handle.deleteMany({ where: { userId } });
    const { email } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
    await eraseTraces(tx, { id: userId, email });
    await eraseMedia(tx, userId);
    await tx.user.update({
      where: { id: userId },
      data: {
        status: "DELETED",
        email: `deleted+${userId}@invalid.local`,
        pendingEmail: null,
        username: `deleted-${userId}`,
        passwordHash: null,
        emailVerifiedAt: null,
        deletionScheduledFor: null,
        termsVersion: null,
        termsAcceptedAt: null,
        privacyVersion: null,
        privacyAcceptedAt: null,
        ageConfirmedAt: null,
        ageConfirmedMinimum: null,
      },
    });
    return true;
  });
  if (erased) {
    await audit({ actorId: null, action: "auth.account_deleted", entityType: "User", entityId: userId });
    await flushInlineJobs();
  }
  return erased;
}

// ───────────── Terms acceptance ─────────────

/** Records that the member accepted the current Terms and Privacy Policy (after a version bump, or for accounts created before these records). */
export async function acceptCurrentTerms(actor: Actor) {
  const now = new Date();
  await db.user.update({
    where: { id: actor.id },
    data: { termsVersion: TERMS_VERSION, termsAcceptedAt: now, privacyVersion: PRIVACY_VERSION, privacyAcceptedAt: now },
  });
  await audit({ actorId: actor.id, action: "auth.terms_accepted", entityType: "User", entityId: actor.id, metadata: { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION } });
}

/** True when the member has not accepted the current Terms and Privacy Policy yet. */
export async function needsTermsAcceptance(userId: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { termsVersion: true, privacyVersion: true } });
  return !!u && !hasAcceptedCurrentTerms(u);
}
