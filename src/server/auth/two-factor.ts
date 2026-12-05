import "server-only";
import { randomBytes } from "node:crypto";
import { siteConfig } from "@/lib/constants";
import { db } from "../db";
import { audit } from "../audit";
import { supportEmail } from "../env";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import { randomToken, sha256 } from "../security/crypto";
import { backoffLimit, resetRateLimit } from "../security/rate-limit";
import { decryptSecret, encryptSecret, keyringFromEnv, secretBox } from "../security/secret-box";
import { base32Decode, base32Encode, generateTotpSecret, otpauthUri, verifyTotp } from "../security/totp";
import { requirePassword } from "./password";
import { completeSignIn } from "./service";
import type { Actor, RequestContext } from "./types";
import { at } from "@/lib/invariant";

/**
 * Two-factor authentication (SEC-09): TOTP enrolment with confirmation, one-time recovery codes,
 * the second sign-in step, step-up re-authentication for staff tools, and turning it off.
 */

/** How long the second sign-in step stays open after the password was accepted. */
export const LOGIN_CHALLENGE_TTL_MS = 10 * 60_000;
export const RECOVERY_CODE_COUNT = 10;
/** Second sign-in steps kept open per account (one per device signing in at once); older ones are dropped. */
export const MAX_PENDING_CHALLENGES = 5;

export type SecondFactorMethod = "totp" | "recovery";
type Purpose = "login" | "step_up" | "enrol" | "regenerate" | "disable";

const INCORRECT = "That code didn't work. Check your authenticator app and try again.";
const secretContext = (userId: string) => `two-factor:${userId}`;

/** Per-account code attempts: 5 free, then 30s doubling up to 1 hour between attempts (like the login backoff). */
export const CODE_BACKOFF = { baseSec: 30, maxSec: 60 * 60 };
const limitCodeAttempts = (userId: string) => backoffLimit("twoFactor", userId, CODE_BACKOFF);

// ───────────── Recovery codes ─────────────

/** 16 base32 characters (80 bits) shown as xxxx-xxxx-xxxx-xxxx. */
function newRecoveryCode() {
  return base32Encode(randomBytes(10)).toLowerCase().replace(/(.{4})(?!$)/g, "$1-");
}

/** Case, spaces and dashes don't matter; 0 and 1 are read as o and l (base32 has neither digit). */
export function normalizeRecoveryCode(input: string) {
  return input.toLowerCase().replace(/[\s-]/g, "").replace(/0/g, "o").replace(/1/g, "l");
}

const recoveryHash = (userId: string, normalized: string) => sha256(`${userId}:${normalized}`);

/** Replaces every recovery code of the user; returns the new ones (shown once, never stored in clear). */
async function replaceRecoveryCodes(userId: string) {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  await db.$transaction([
    db.recoveryCode.deleteMany({ where: { userId } }),
    db.recoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: recoveryHash(userId, normalizeRecoveryCode(c)) })) }),
  ]);
  return codes;
}

// ───────────── Status & enrolment ─────────────

export async function hasTwoFactor(userId: string) {
  return !!(await db.twoFactor.findFirst({ where: { userId, enabledAt: { not: null } }, select: { userId: true } }));
}

export type TwoFactorStatus = {
  enabledAt: Date | null;
  recoveryCodesLeft: number;
  /** Set while enrolment awaits its first code: the key to add to an authenticator app. */
  pending: { secret: string; uri: string } | null;
};

export async function getTwoFactorStatus(actor: Actor & { email: string }): Promise<TwoFactorStatus> {
  const tf = await db.twoFactor.findUnique({ where: { userId: actor.id } });
  if (!tf) return { enabledAt: null, recoveryCodesLeft: 0, pending: null };
  if (tf.enabledAt) {
    const recoveryCodesLeft = await db.recoveryCode.count({ where: { userId: actor.id, usedAt: null } });
    return { enabledAt: tf.enabledAt, recoveryCodesLeft, pending: null };
  }
  const secret = decryptSecret(tf.secret, secretContext(actor.id));
  return { enabledAt: null, recoveryCodesLeft: 0, pending: { secret, uri: otpauthUri({ issuer: siteConfig.name, account: actor.email, secret }) } };
}

/** Starts (or restarts) enrolment with a fresh secret. Turning it off first is required to replace an active one. */
export async function startTwoFactorEnrollment(actor: Actor) {
  const existing = await db.twoFactor.findUnique({ where: { userId: actor.id }, select: { enabledAt: true } });
  if (existing?.enabledAt) throw new ConflictError("Two-factor authentication is already on.");
  const secret = encryptSecret(generateTotpSecret(), secretContext(actor.id));
  await db.twoFactor.upsert({
    where: { userId: actor.id },
    create: { userId: actor.id, secret },
    update: { secret, lastUsedStep: null },
  });
}

export async function cancelTwoFactorEnrollment(actor: Actor) {
  await db.twoFactor.deleteMany({ where: { userId: actor.id, enabledAt: null } });
}

/**
 * Turns two-factor on once the user re-enters their password (a stolen session alone must not be able to
 * bind an attacker's authenticator) and proves the authenticator works; returns the recovery codes.
 * The current session counts as verified, so staff can go straight to their tools.
 */
export async function confirmTwoFactorEnrollment(actor: Actor, currentPassword: string, code: string, sessionToken: string | null, ctx: RequestContext = {}) {
  await requirePassword(actor, currentPassword);
  await limitCodeAttempts(actor.id);
  const tf = await db.twoFactor.findUnique({ where: { userId: actor.id } });
  if (!tf || tf.enabledAt) throw new ConflictError(tf ? "Two-factor authentication is already on." : "Start the setup again.");
  const step = verifyTotp(base32Decode(decryptSecret(tf.secret, secretContext(actor.id))), code.replace(/\s/g, ""));
  if (step === null) {
    await audit({ actorId: actor.id, action: "auth.two_factor_failed", entityType: "User", entityId: actor.id, metadata: { purpose: "enrol" }, ip: ctx.ip });
    throw new ValidationError(INCORRECT, { code: INCORRECT });
  }
  const enabled = await db.twoFactor.updateMany({ where: { userId: actor.id, enabledAt: null, secret: tf.secret }, data: { enabledAt: new Date(), lastUsedStep: step } });
  if (enabled.count !== 1) throw new ConflictError("Start the setup again.");
  const codes = await replaceRecoveryCodes(actor.id);
  await markSessionVerified(actor.id, sessionToken);
  await resetRateLimit("twoFactor", actor.id);
  await audit({ actorId: actor.id, action: "auth.two_factor_enabled", entityType: "User", entityId: actor.id, ip: ctx.ip });
  return { recoveryCodes: codes };
}

// ───────────── Verifying a second factor ─────────────

/**
 * Accepts a current TOTP code (each time step only once) or an unused recovery code (consumed).
 * Attempts are rate-limited per account across all purposes; failures are audited.
 */
async function verifySecondFactor(userId: string, rawCode: string, purpose: Purpose, ctx: RequestContext): Promise<SecondFactorMethod> {
  await limitCodeAttempts(userId);
  const method = await checkCode(userId, rawCode.trim());
  if (!method) {
    await audit({ actorId: userId, action: "auth.two_factor_failed", entityType: "User", entityId: userId, metadata: { purpose }, ip: ctx.ip });
    throw new ValidationError(INCORRECT, { code: INCORRECT });
  }
  await resetRateLimit("twoFactor", userId);
  if (method === "recovery") {
    const remaining = await db.recoveryCode.count({ where: { userId, usedAt: null } });
    await audit({ actorId: userId, action: "auth.recovery_code_used", entityType: "User", entityId: userId, metadata: { purpose, remaining }, ip: ctx.ip });
  }
  return method;
}

async function checkCode(userId: string, code: string): Promise<SecondFactorMethod | null> {
  const tf = await db.twoFactor.findUnique({ where: { userId } });
  if (!tf?.enabledAt) return null;
  const digits = code.replace(/\s/g, "");
  if (/^\d{6}$/.test(digits)) {
    const step = verifyTotp(base32Decode(decryptSecret(tf.secret, secretContext(userId))), digits);
    if (step === null) return null;
    // Refuses a step at or before the last accepted one, so an observed code can't be replayed.
    const used = await db.twoFactor.updateMany({
      where: { userId, enabledAt: { not: null }, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
      data: { lastUsedStep: step },
    });
    return used.count === 1 ? "totp" : null;
  }
  const normalized = normalizeRecoveryCode(code);
  if (!/^[a-z2-7]{16}$/.test(normalized)) return null;
  const consumed = await db.recoveryCode.updateMany({
    where: { userId, codeHash: recoveryHash(userId, normalized), usedAt: null },
    data: { usedAt: new Date() },
  });
  return consumed.count === 1 ? "recovery" : null;
}

async function markSessionVerified(userId: string, sessionToken: string | null) {
  if (!sessionToken) return;
  await db.session.updateMany({ where: { tokenHash: sha256(sessionToken), userId }, data: { twoFactorVerifiedAt: new Date() } });
}

// ───────────── Sign-in second step ─────────────

/**
 * Called once the password is accepted for an account with two-factor on. The token (kept in an
 * httpOnly cookie) only lets its holder submit a code: it is not a session and grants nothing else.
 * Other pending challenges are left alone, so signing in on one device doesn't break a sign-in in
 * progress on another; each expires on its own, only the newest few are kept, and password changes
 * and resets clear them all.
 */
export async function issueLoginChallenge(userId: string) {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + LOGIN_CHALLENGE_TTL_MS);
  await db.authToken.create({ data: { userId, type: "TWO_FACTOR_LOGIN", tokenHash: sha256(token), expiresAt } });
  const stale = await db.authToken.findMany({
    where: { userId, type: "TWO_FACTOR_LOGIN" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: MAX_PENDING_CHALLENGES,
    select: { id: true },
  });
  if (stale.length) await db.authToken.deleteMany({ where: { id: { in: stale.map((t) => t.id) } } });
  return { token, expiresAt };
}

const EXPIRED = "Your sign-in attempt expired. Sign in again.";

/** Completes sign-in with a code; returns the user to start a session for. The challenge is single-use. */
export async function completeLoginChallenge(token: string, code: string, ctx: RequestContext = {}) {
  const record = await db.authToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!record || record.type !== "TWO_FACTOR_LOGIN" || record.usedAt || record.expiresAt < new Date()) throw new ValidationError(EXPIRED);
  const method = await verifySecondFactor(record.userId, code, "login", ctx);
  const consumed = await db.authToken.updateMany({
    where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (consumed.count !== 1) throw new ValidationError(EXPIRED);
  const user = await db.user.findUnique({ where: { id: record.userId }, select: { id: true, status: true } });
  if (!user || user.status === "DELETED") throw new ValidationError(EXPIRED);
  if (user.status === "SUSPENDED") throw new ForbiddenError(`This account has been suspended. Contact support at ${supportEmail()} if you think this is a mistake.`);
  // Same effects as a password-only sign-in (reactivation, cancelling a pending deletion), under the account lock.
  await completeSignIn(user.id, ctx, { twoFactor: method });
  return { userId: user.id, method };
}

// ───────────── Step-up, recovery codes, turning off ─────────────

/** Re-authentication for staff tools: a fresh code marks this session as recently verified. */
export async function confirmStepUp(actor: Actor, code: string, sessionToken: string | null, ctx: RequestContext = {}) {
  if (!sessionToken) throw new ValidationError(EXPIRED);
  const method = await verifySecondFactor(actor.id, code, "step_up", ctx);
  await markSessionVerified(actor.id, sessionToken);
  await audit({ actorId: actor.id, action: "auth.two_factor_step_up", entityType: "User", entityId: actor.id, metadata: { method }, ip: ctx.ip });
}

export async function regenerateRecoveryCodes(actor: Actor, code: string, ctx: RequestContext = {}) {
  await verifySecondFactor(actor.id, code, "regenerate", ctx);
  const codes = await replaceRecoveryCodes(actor.id);
  await audit({ actorId: actor.id, action: "auth.recovery_codes_regenerated", entityType: "User", entityId: actor.id, ip: ctx.ip });
  return { recoveryCodes: codes };
}

/** Needs both the password and a code. Staff lose access to their tools until they enrol again. */
export async function disableTwoFactor(actor: Actor, currentPassword: string, code: string, ctx: RequestContext = {}) {
  if (!(await hasTwoFactor(actor.id))) throw new ConflictError("Two-factor authentication is already off.");
  await requirePassword(actor, currentPassword);
  await verifySecondFactor(actor.id, code, "disable", ctx);
  await db.$transaction([
    db.twoFactor.deleteMany({ where: { userId: actor.id } }),
    db.recoveryCode.deleteMany({ where: { userId: actor.id } }),
    db.authToken.deleteMany({ where: { userId: actor.id, type: "TWO_FACTOR_LOGIN" } }),
    db.session.updateMany({ where: { userId: actor.id }, data: { twoFactorVerifiedAt: null } }),
  ]);
  await audit({ actorId: actor.id, action: "auth.two_factor_disabled", entityType: "User", entityId: actor.id, ip: ctx.ip });
}

// ───────────── Key rotation ─────────────

export type ReencryptSummary = { scanned: number; reencrypted: number; current: number; changed: number; failed: number; failedUserIds: string[] };

/**
 * Re-encrypts every stored TOTP secret that is not yet under TWO_FACTOR_ENCRYPTION_KEY (v1 rows, or v2 rows
 * under TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS), for `npm run security:reencrypt-2fa`. Idempotent and safe while
 * the app runs: each row is rewritten only if its secret is still the value read (`changed` counts rows a
 * member re-enrolled or removed meanwhile; a new enrolment already uses the current key). A row that no configured key opens is
 * left as it is and counted in `failed`. Audited once, with the counts, when anything was written.
 */
export async function reencryptTwoFactorSecrets({ dryRun = false, batchSize = 200, operator = null as string | null } = {}): Promise<ReencryptSummary> {
  const box = secretBox(keyringFromEnv());
  const summary: ReencryptSummary = { scanned: 0, reencrypted: 0, current: 0, changed: 0, failed: 0, failedUserIds: [] };
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.twoFactor.findMany({
      select: { userId: true, secret: true },
      orderBy: { userId: "asc" },
      take: batchSize,
      ...(cursor ? { cursor: { userId: cursor }, skip: 1 } : {}),
    });
    if (rows.length === 0) break;
    cursor = at(rows, rows.length - 1).userId;
    for (const row of rows) {
      summary.scanned++;
      if (!box.needsReencryption(row.secret)) {
        summary.current++;
        continue;
      }
      let resealed: string;
      try {
        resealed = box.encrypt(box.decrypt(row.secret, secretContext(row.userId)), secretContext(row.userId));
      } catch {
        summary.failed++;
        summary.failedUserIds.push(row.userId);
        continue;
      }
      if (dryRun) {
        summary.reencrypted++;
        continue;
      }
      const updated = await db.twoFactor.updateMany({ where: { userId: row.userId, secret: row.secret }, data: { secret: resealed } });
      if (updated.count === 1) summary.reencrypted++;
      else summary.changed++;
    }
  }
  if (!dryRun && summary.reencrypted > 0) {
    await audit({
      actorId: null,
      action: "security.two_factor_key_rotated",
      entityType: "TwoFactor",
      metadata: { operator, scanned: summary.scanned, reencrypted: summary.reencrypted, failed: summary.failed },
      requestId: null,
      userAgent: null,
    });
  }
  return summary;
}
