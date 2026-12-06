import "server-only";
import { db } from "../db";
import { audit } from "../audit";
import { ConflictError, ForbiddenError, NotFoundError, StepUpRequiredError, ValidationError, isUniqueViolation } from "../errors";
import { flushInlineJobs } from "../jobs/queue";
import { cancelQueuedEmails, queueEmail } from "../mail/outbox";
import { sha256 } from "../security/crypto";
import { rateLimit, resetRateLimit } from "../security/rate-limit";
import { isEmailReserved, lockCredentials } from "./service";
import { hasRecentTwoFactor, type Actor, type RequestContext } from "./types";
import { noticesFor } from "@/lib/i18n/messages/notices";
import { fill } from "@/lib/i18n/text";

/**
 * Staff-assisted account recovery (LAUNCH-10), for a member who lost their email inbox, or their
 * authenticator and every recovery code. The procedure, and above all how staff check the requester's
 * identity out of band before running this, is docs/ops/account-recovery.md. The tool only executes the
 * reset: it never decides that someone is who they claim to be.
 *
 * Rules, all enforced here whatever the caller:
 * - ADMIN only, with a second factor entered in this session within RECOVERY_REAUTH_MINUTES (the
 *   action asks for a fresh code with the form, so the window is in practice zero);
 * - never on the administrator's own account (another admin must do it), never on a suspended or
 *   deleted account;
 * - a written reason is required, and recorded in the audit log with the administrator and their IP;
 * - every session and pending sign-in of the member is revoked, every emailed link is invalidated and
 *   the password is cleared, so the only way back in is the reset link mailed to the account's
 *   (possibly new) address; staff never learn or set a password;
 * - the member is told on every channel the account has: a notice to the current address (and to the
 *   previous one when the address is replaced), and an in-app notice they see when they sign back in.
 */

/** Recovery needs a second factor entered this recently, much fresher than the 15 minutes other staff tools accept. */
export const RECOVERY_REAUTH_MINUTES = 5;
export const RECOVERY_REASON_MIN = 20;
export const RECOVERY_REASON_MAX = 1000;

export type RecoveryInput = {
  userId: string;
  /** Free text: the support ticket, what was checked and how. Recorded in the audit log, never shown to the member. */
  reason: string;
  /** Turn off two-factor authentication and delete the recovery codes (lost device and codes). */
  resetTwoFactor: boolean;
  /** Move the account to this address (lost inbox); the reset link goes there. */
  newEmail?: string | undefined;
  /** The username the administrator typed to confirm the target (the form requires it): must match. */
  confirmUsername?: string;
};

export type RecoveryResult = { twoFactorReset: boolean; emailReplaced: boolean; sessionsRevoked: number };

function assertRecoveryAdmin(actor: Actor, now = Date.now()) {
  if (actor.role !== "ADMIN") throw new ForbiddenError();
  const at = actor.twoFactorVerifiedAt?.getTime();
  if (!at || now - at > RECOVERY_REAUTH_MINUTES * 60_000 || at > now + 60_000) {
    throw new StepUpRequiredError("Enter a current code from your authenticator app to recover an account.");
  }
}

const EMAIL_RE = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;

/**
 * Recovers a member's account: resets two-factor, replaces the email address, or both; and in every
 * case revokes all sessions and links, clears the password and mails a reset link.
 */
export async function recoverAccount(actor: Actor, input: RecoveryInput, ctx: RequestContext = {}): Promise<RecoveryResult> {
  assertRecoveryAdmin(actor);
  await rateLimit("staffRecovery", actor.id);
  const reason = input.reason.trim();
  if (reason.length < RECOVERY_REASON_MIN || reason.length > RECOVERY_REASON_MAX) {
    throw new ValidationError("Please check the highlighted fields.", { reason: `Write ${RECOVERY_REASON_MIN} to ${RECOVERY_REASON_MAX} characters: the ticket, what you checked and how` });
  }
  const newEmail = input.newEmail?.trim().toLowerCase() || null;
  if (newEmail && (newEmail.length > 254 || !EMAIL_RE.test(newEmail))) {
    throw new ValidationError("Please check the highlighted fields.", { newEmail: "Enter a valid email address" });
  }
  if (!input.resetTwoFactor && !newEmail) throw new ValidationError("Choose what to recover: two-factor, the email address, or both.");
  if (input.userId === actor.id) throw new ForbiddenError("You can't recover your own account. Ask another administrator.");

  let outcome: RecoveryResult & { previousEmail: string; email: string };
  try {
    outcome = await db.$transaction(async (tx) => {
      await lockCredentials(tx, input.userId);
      const user = await tx.user.findUnique({
        where: { id: input.userId },
        select: { email: true, username: true, status: true, locale: true, twoFactor: { select: { enabledAt: true } } },
      });
      if (!user || user.status === "DELETED") throw new NotFoundError("That account doesn't exist.");
      if (input.confirmUsername !== undefined && input.confirmUsername.trim().replace(/^@/, "").toLowerCase() !== user.username.toLowerCase()) {
        throw new ValidationError("Please check the highlighted fields.", { confirmUsername: `Type the member's username, ${user.username}, to confirm` });
      }
      if (user.status === "SUSPENDED") throw new ConflictError("This account is suspended. Lift the suspension first if it should be recovered.");
      const hasTwoFactor = !!user.twoFactor?.enabledAt;
      if (input.resetTwoFactor && !hasTwoFactor && !newEmail) {
        throw new ConflictError("This account has no two-factor authentication to reset. If the member forgot their password, they can reset it from the sign-in page.");
      }
      if (newEmail) {
        if (newEmail === user.email.toLowerCase()) throw new ValidationError("Please check the highlighted fields.", { newEmail: "This is already the account's address" });
        const taken = (await tx.user.findFirst({ where: { email: newEmail, id: { not: input.userId } }, select: { id: true } })) || (await isEmailReserved(tx, newEmail, input.userId));
        if (taken) throw new ConflictError("That address belongs to (or is reserved for) another account.");
      }

      const { count: sessionsRevoked } = await tx.session.deleteMany({ where: { userId: input.userId } });
      // Every link and pending sign-in: verification, reset, email change and revert links, restore links,
      // second-factor challenges. The reset link queued below is issued fresh when it is sent.
      await tx.authToken.deleteMany({ where: { userId: input.userId } });
      await cancelQueuedEmails(tx, input.userId, ["verify-email", "password-reset", "email-change-confirm", "email-in-use", "email-change-notice"]);
      const twoFactorReset = input.resetTwoFactor && hasTwoFactor;
      if (input.resetTwoFactor) {
        await tx.twoFactor.deleteMany({ where: { userId: input.userId } });
        await tx.recoveryCode.deleteMany({ where: { userId: input.userId } });
      }
      const email = newEmail ?? user.email;
      await tx.user.update({
        where: { id: input.userId },
        // A replaced address is unverified until the member uses the reset link sent to it (resetPassword verifies it).
        data: { passwordHash: null, pendingEmail: null, ...(newEmail ? { email: newEmail, emailVerifiedAt: null } : {}) },
      });
      await queueEmail(tx, { kind: "password-reset", to: email, userId: input.userId });
      await queueEmail(tx, { kind: "account-recovered", to: user.email, userId: input.userId });
      if (newEmail) await queueEmail(tx, { kind: "account-recovered", to: newEmail, userId: input.userId });
      // Mandatory in-app notice (no preference applies), read once the member is back in. Says what changed, not why.
      // In the member's saved language (I18N-05): the notice is a stored snapshot.
      const n = noticesFor(user.locale).moderation;
      const parts = [...(twoFactorReset ? [n.recoveredTwoFactor] : []), ...(newEmail ? [n.recoveredEmail] : [])];
      const changes = parts.length === 2 ? fill(n.recoveredBoth, { first: parts[0] ?? "", second: parts[1] ?? "" }) : (parts[0] ?? n.recoveredDefault);
      await tx.notification.create({
        data: {
          userId: input.userId,
          type: "ACCOUNT_SECURITY",
          href: "/settings/security",
          text: fill(n.recovered, { changes }),
        },
      });
      return { twoFactorReset, emailReplaced: !!newEmail, sessionsRevoked, previousEmail: user.email, email };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("That address belongs to another account.");
    throw e;
  }

  // The member can start over at once: lift any sign-in or code backoff built up by whoever was locked out (or locking them out).
  await resetRateLimit("loginAccount", outcome.previousEmail.toLowerCase());
  if (outcome.emailReplaced) await resetRateLimit("loginAccount", outcome.email);
  await resetRateLimit("twoFactor", input.userId);
  await audit({
    actorId: actor.id,
    action: "staff.account_recovered",
    entityType: "User",
    entityId: input.userId,
    metadata: {
      reason,
      twoFactorReset: outcome.twoFactorReset,
      emailReplaced: outcome.emailReplaced,
      sessionsRevoked: outcome.sessionsRevoked,
      ...(outcome.emailReplaced ? { previousEmailHash: sha256(outcome.previousEmail.toLowerCase()), emailHash: sha256(outcome.email) } : {}),
    },
    ip: ctx.ip ?? null,
  });
  if (outcome.twoFactorReset) {
    await audit({ actorId: actor.id, action: "auth.two_factor_disabled", entityType: "User", entityId: input.userId, metadata: { reason: "staff_recovery" }, ip: ctx.ip ?? null });
  }
  await flushInlineJobs();
  return { twoFactorReset: outcome.twoFactorReset, emailReplaced: outcome.emailReplaced, sessionsRevoked: outcome.sessionsRevoked };
}

/** Lost authenticator and recovery codes: turns two-factor off and forces a password reset (the issue's `resetTwoFactorForUser`). */
export function resetTwoFactorForUser(actor: Actor, userId: string, reason: string, ctx: RequestContext = {}) {
  return recoverAccount(actor, { userId, reason, resetTwoFactor: true }, ctx);
}

/** Lost email inbox: moves the account to `newEmail` and sends the password reset link there. */
export function replaceEmailForUser(actor: Actor, userId: string, newEmail: string, reason: string, ctx: RequestContext = {}) {
  return recoverAccount(actor, { userId, reason, resetTwoFactor: false, newEmail }, ctx);
}

// ───────────── Reads for the recovery tool (/moderation/recovery) ─────────────

/**
 * Finds the account a recovery request is about, by exact username (with or without @) or exact email.
 * No partial matching: the tool is not a member directory. ADMIN only, within the usual staff step-up
 * window (the recovery itself asks for a fresh code).
 */
export async function findAccountForRecovery(actor: Actor, query: string) {
  if (actor.role !== "ADMIN") throw new ForbiddenError();
  if (!hasRecentTwoFactor(actor)) throw new StepUpRequiredError();
  const q = query.trim().replace(/^@/, "").toLowerCase();
  if (!q || q.length > 254) return null;
  const user = await db.user.findFirst({
    where: { OR: [{ email: q }, { username: q }], status: { not: "DELETED" } },
    select: {
      id: true, username: true, email: true, emailVerifiedAt: true, status: true, role: true, createdAt: true, lastLoginAt: true,
      pendingEmail: true,
      profile: { select: { displayName: true } },
      twoFactor: { select: { enabledAt: true } },
      _count: { select: { sessions: true, recoveryCodes: { where: { usedAt: null } } } },
    },
  });
  if (!user) return null;
  const history = await db.auditLog.findMany({
    where: { action: "staff.account_recovered", entityType: "User", entityId: user.id },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { id: true, createdAt: true, metadata: true, actor: { select: { username: true } } },
  });
  return { ...user, recoveries: history };
}
