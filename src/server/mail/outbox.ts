import "server-only";
import type { AuthTokenType, EmailStatus } from "@/generated/prisma/enums";
import { db, type Tx } from "../db";
import { env } from "../env";
import { enqueue } from "../jobs/queue";
import { logger } from "../logger";
import { randomToken, sha256 } from "../security/crypto";
import { EmailDeliveryError, describeDeliveryError, sendEmail } from "./mailer";
import { isSuppressed } from "./suppression";
import { createUnsubscribeToken, listUnsubscribeHeaders, unsubscribePageUrl } from "./unsubscribe-token";
import {
  accountDeletionTemplate,
  accountRecoveredTemplate,
  deletionCancelledTemplate,
  defaultSuspensionReason,
  emailChangeConfirmTemplate,
  emailLocale,
  emailChangeNoticeTemplate,
  emailChangeRevertedTemplate,
  emailInUseTemplate,
  failedLoginsTemplate,
  notificationDigestTemplate,
  passwordChangedTemplate,
  resetPasswordTemplate,
  signupAttemptTemplate,
  suspensionAppealUpheldTemplate,
  suspensionNoticeTemplate,
  verifyEmailTemplate,
} from "./templates";
import { required } from "@/lib/invariant";

/**
 * Asynchronous email (outbox + `send-email` job).
 *
 * Requesting an email writes an EmailOutbox row (status QUEUED) and a `send-email` job, in the
 * transaction of the change that causes it, so the email exists if and only if the change committed,
 * and no request waits on SMTP. The job renders the email, delivers it and records the outcome; a
 * transport failure throws, so the queue retries it with backoff, and the row becomes FAILED only
 * when the job is DEAD. A row is SENT only once the SMTP server accepted the message.
 *
 * Secrets: verification and reset links carry bearer tokens, and only their SHA-256 is ever stored.
 * So the token is not issued when the email is requested but when the job sends it: the job creates
 * the AuthToken, renders the link in memory and hands it to SMTP. The job payload holds only the
 * outbox id, the outbox row holds only the recipient and the template name until the email is sent,
 * and error text is sanitized. The rendered body is never written to the database (not even after
 * sending) unless MAIL_STORE_BODIES is on, which is for local development only (/dev/mailbox and the
 * integration tests) and refused in production. Rows stored before this rule were redacted by the
 * 20261204000000_redact_outbox_token_links migration; purging old outbox rows is the retention job (#16).
 */

export type EmailKind =
  | "verify-email"
  | "password-reset"
  | "password-changed"
  | "failed-logins"
  /** To the holder of a registered address someone tried to sign up with. */
  | "signup-attempt"
  | "notification-digest"
  /** To the requested new address: the link that applies an email change. */
  | "email-change-confirm"
  /** To the current address: an email change was requested, with a link to undo it. */
  | "email-change-notice"
  /** To a requested new address that already has an account, instead of a confirmation link. */
  | "email-in-use"
  /** To the address an account was taken back from by a revert link. */
  | "email-change-reverted"
  /** The deletion was scheduled, with the restore link (ACCOUNT_RESTORE). */
  | "account-deletion"
  /** A pending deletion was cancelled by signing in. */
  | "deletion-cancelled"
  /** The account was suspended: the moderator's reason and a one-time appeal link (APPEAL). */
  | "suspension-notice"
  /** A suspended member's appeal was reviewed and the suspension stands. */
  | "appeal-upheld"
  /** Staff recovered the account (src/server/auth/recovery.ts): to its current address, and to the previous one if it was replaced. */
  | "account-recovered";

/** With the backoff of src/server/jobs/runner.ts, 10 attempts span up to about 1.5 hours of provider outage. */
export const SEND_EMAIL_MAX_ATTEMPTS = 10;
export const VERIFY_TTL_MS = 48 * 3600 * 1000;
export const RESET_TTL_MS = 3600 * 1000;
export const EMAIL_CHANGE_TTL_MS = 24 * 3600 * 1000;
/** Long enough for the owner to notice a hijack after it was confirmed. */
export const EMAIL_REVERT_TTL_MS = 7 * 24 * 3600 * 1000;
/** A suspended member can appeal for this long after the notice was sent. */
export const APPEAL_TTL_MS = 30 * 24 * 3600 * 1000;

/** Tokens sent by email. TWO_FACTOR_LOGIN challenges live in a cookie (src/server/auth/two-factor.ts). */
type EmailedTokenType = Exclude<AuthTokenType, "TWO_FACTOR_LOGIN">;

/** A restore link (ACCOUNT_RESTORE) has no fixed lifetime: it expires when the deletion grace period ends. */
const TOKEN_TTL_MS: Record<Exclude<EmailedTokenType, "ACCOUNT_RESTORE">, number> = {
  EMAIL_VERIFY: VERIFY_TTL_MS,
  PASSWORD_RESET: RESET_TTL_MS,
  EMAIL_CHANGE: EMAIL_CHANGE_TTL_MS,
  EMAIL_REVERT: EMAIL_REVERT_TTL_MS,
  APPEAL: APPEAL_TTL_MS,
};

const PENDING_SUBJECT = "(rendered when sent)";
const PENDING_BODY = "[Rendered when the email is sent]";
export const OMITTED_BODY = "[Email body not stored (MAIL_STORE_BODIES is off)]";

/** Whether finished emails keep their rendered body in the outbox (MAIL_STORE_BODIES, local development only). */
const storeBodies = () => env().MAIL_STORE_BODIES;

/**
 * Queues an email for `userId` at address `to`. Pass the transaction of the change that causes it.
 * Call flushInlineJobs() after the transaction commits.
 */
export async function queueEmail(tx: Tx, email: { kind: EmailKind; to: string; userId: string }) {
  const row = await tx.emailOutbox.create({
    data: { kind: email.kind, to: email.to, userId: email.userId, subject: PENDING_SUBJECT, text: PENDING_BODY },
    select: { id: true },
  });
  await enqueue("send-email", { outboxId: row.id }, { tx, dedupeKey: `send-email:${row.id}`, maxAttempts: SEND_EMAIL_MAX_ATTEMPTS });
  return row.id;
}

/**
 * Cancels the user's queued (not yet sent) emails of these kinds, e.g. pending reset links once the
 * password changed. Call it in the credential transaction, under the user's row lock: the job issues
 * tokens under the same lock and re-checks the row, so a cancelled email never gets a token.
 */
export async function cancelQueuedEmails(tx: Tx, userId: string, kinds: EmailKind[]) {
  await tx.emailOutbox.updateMany({
    where: { userId, kind: { in: kinds }, status: "QUEUED" },
    data: { status: "CANCELLED", ...(storeBodies() ? {} : { text: OMITTED_BODY }) },
  });
}

/** `headers` are sent but never stored (only the digest has any: List-Unsubscribe, RFC 8058). */
type Rendered = { subject: string; text: string; tokenHash?: string; headers?: Record<string, string> };
/** A digest that no longer fits its recipient: cancel the email but release its notifications. */
const RELEASE = Symbol("release");
type OutboxRow = { id: string; kind: string; to: string; userId: string | null };

/** The `send-email` job handler. Idempotent: a row that is no longer QUEUED is left alone. */
export async function deliverOutboxEmail(outboxId: string) {
  const row = await db.emailOutbox.findUnique({ where: { id: outboxId }, select: { id: true, kind: true, to: true, userId: true, status: true } });
  if (!row || row.status !== "QUEUED") return;
  // Checked before rendering, so no token is issued for an address we will not mail.
  if (await isSuppressed(row.to)) return finish(row, "SUPPRESSED");
  const rendered = await render(row);
  if (rendered === RELEASE) return finish(row, "CANCELLED", undefined, { release: true });
  if (!rendered) return finish(row, "CANCELLED");

  let status: "SENT" | "LOGGED" | "SUPPRESSED";
  try {
    ({ status } = await sendEmail({ to: row.to, subject: rendered.subject, text: rendered.text, kind: row.kind, headers: rendered.headers }));
  } catch (err) {
    await discardToken(rendered);
    const error = err instanceof EmailDeliveryError ? err.message : describeDeliveryError(err);
    await db.emailOutbox.updateMany({ where: { id: row.id, status: "QUEUED" }, data: { error } });
    throw err instanceof EmailDeliveryError ? err : new EmailDeliveryError(error);
  }
  if (status === "SUPPRESSED") await discardToken(rendered);
  await finish(row, status, rendered);
}

/** Dead-job hook: the email could not be delivered within its attempts. */
export async function failOutboxEmail(outboxId: string) {
  const failed = await db.$transaction(async (tx) => {
    const { count } = await tx.emailOutbox.updateMany({
      where: { id: outboxId, status: "QUEUED" },
      data: { status: "FAILED", ...(storeBodies() ? {} : { text: OMITTED_BODY }) },
    });
    if (count) await tx.notification.updateMany({ where: { emailOutboxId: outboxId, emailStatus: "QUEUED" }, data: { emailStatus: "FAILED" } });
    return count > 0;
  });
  if (failed) logger.error("mail.failed", { outboxId });
}

/**
 * Records the final status, the rendered subject and (with MAIL_STORE_BODIES only) the rendered body. Digest notifications follow
 * the email, or with `release` go back to the unclaimed QUEUED pool for the next digest run.
 */
async function finish(row: OutboxRow, status: EmailStatus, rendered?: Rendered, opts: { release?: boolean } = {}) {
  const content = {
    ...(rendered ? { subject: rendered.subject } : {}),
    ...(!storeBodies() ? { text: OMITTED_BODY } : rendered ? { text: rendered.text } : {}),
  };
  await db.$transaction(async (tx) => {
    const { count } = await tx.emailOutbox.updateMany({
      where: { id: row.id, status: "QUEUED" },
      // A finished email keeps no stale error from an earlier failed attempt.
      data: { status, ...content, error: null, ...(status === "SENT" ? { sentAt: new Date() } : {}) },
    });
    if (count && row.kind === "notification-digest") {
      await tx.notification.updateMany({
        where: { emailOutboxId: row.id, emailStatus: "QUEUED" },
        data: opts.release ? { emailOutboxId: null } : { emailStatus: status },
      });
    }
  });
  logger.info(`mail.${status.toLowerCase()}`, { kind: row.kind, outboxId: row.id });
}

async function discardToken(rendered: Rendered) {
  if (rendered.tokenHash) await db.authToken.deleteMany({ where: { tokenHash: rendered.tokenHash, usedAt: null } });
}

const nameOf = (u: { username: string; profile: { displayName: string } | null }) => u.profile?.displayName ?? u.username;
const userSelect = { email: true, pendingEmail: true, username: true, status: true, emailVerifiedAt: true, locale: true, profile: { select: { displayName: true } } } as const;

/** Renders the email; null when it no longer applies (CANCELLED), RELEASE for a digest whose recipient changed. */
async function render(row: OutboxRow): Promise<Rendered | typeof RELEASE | null> {
  if (!row.userId) return null;
  switch (row.kind) {
    case "verify-email":
      return issueTokenAndRender(row, row.userId, "EMAIL_VERIFY");
    case "password-reset":
      return issueTokenAndRender(row, row.userId, "PASSWORD_RESET");
    case "account-deletion":
      return issueTokenAndRender(row, row.userId, "ACCOUNT_RESTORE");
    case "email-change-confirm":
      return issueTokenAndRender(row, row.userId, "EMAIL_CHANGE");
    case "email-change-notice":
      return issueTokenAndRender(row, row.userId, "EMAIL_REVERT");
    case "suspension-notice":
      return issueTokenAndRender(row, row.userId, "APPEAL");
    case "appeal-upheld": {
      // Only while the suspension stands; the note is the reviewer's, from the latest upheld appeal.
      const user = await db.user.findUnique({ where: { id: row.userId }, select: userSelect });
      if (!user || user.status !== "SUSPENDED") return null;
      const appeal = await db.appeal.findFirst({
        where: { userId: row.userId, targetType: "USER", targetId: row.userId, status: "UPHELD" },
        orderBy: { resolvedAt: "desc" },
        select: { resolutionNote: true },
      });
      return suspensionAppealUpheldTemplate(nameOf(user), appeal?.resolutionNote ?? null, emailLocale(user.locale));
    }
    case "email-in-use": {
      // Only while that address is still the pending request; a newer request or a cancel supersedes it.
      const user = await db.user.findUnique({ where: { id: row.userId }, select: userSelect });
      if (!user || user.status === "DELETED" || !sameAddress(user.pendingEmail, row.to)) return null;
      return emailInUseTemplate(emailLocale(user.locale));
    }
    case "account-recovered": {
      // To every address the account had at the time, even if it changed since: the point is that each one hears of it.
      const user = await db.user.findUnique({ where: { id: row.userId }, select: { ...userSelect, twoFactor: { select: { enabledAt: true } } } });
      if (!user || user.status === "DELETED") return null;
      return accountRecoveredTemplate(nameOf(user), { addressRemoved: !sameAddress(user.email, row.to), twoFactorOff: !user.twoFactor?.enabledAt }, emailLocale(user.locale));
    }
    case "email-change-reverted": {
      const user = await db.user.findUnique({ where: { id: row.userId }, select: userSelect });
      if (!user || user.status === "DELETED") return null;
      return emailChangeRevertedTemplate(emailLocale(user.locale));
    }
    case "password-changed":
    case "failed-logins":
    case "signup-attempt":
    case "deletion-cancelled": {
      // Security alerts go to the address the account had when the event happened, even if it changed since.
      const user = await db.user.findUnique({ where: { id: row.userId }, select: userSelect });
      if (!user || user.status === "DELETED") return null;
      const name = nameOf(user);
      const locale = emailLocale(user.locale);
      if (row.kind === "password-changed") return passwordChangedTemplate(name, locale);
      if (row.kind === "failed-logins") return failedLoginsTemplate(name, locale);
      if (row.kind === "signup-attempt") return signupAttemptTemplate(name, locale);
      return deletionCancelledTemplate(name, locale);
    }
    case "notification-digest": {
      const user = await db.user.findUnique({ where: { id: row.userId }, select: userSelect });
      // Address changed, no longer verified or inactive: release the notifications. The next digest run
      // mails the current address, or drops them for an ineligible account, as it does for any user.
      if (!user || user.status !== "ACTIVE" || !user.emailVerifiedAt || user.email !== row.to) return RELEASE;
      const items = await db.notification.findMany({
        where: { emailOutboxId: row.id, emailStatus: "QUEUED" },
        orderBy: { createdAt: "asc" },
        select: { text: true, href: true, type: true },
      });
      if (items.length === 0) return null;
      // Bulk mail: one-click unsubscribe from every notification email (header and body), plus a link
      // per category in the body. Transactional kinds above get none of this.
      const userId = row.userId;
      const all = createUnsubscribeToken(userId, "ALL");
      const categories = [...new Set(items.map((i) => i.type))].map((type) => ({ type, url: unsubscribePageUrl(createUnsubscribeToken(userId, type)) }));
      const tpl = notificationDigestTemplate(nameOf(user), items, { all: unsubscribePageUrl(all), categories }, emailLocale(user.locale));
      return { ...tpl, headers: listUnsubscribeHeaders(all) };
    }
    default:
      throw new Error(`Unknown email kind "${row.kind}"`);
  }
}

const sameAddress = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

type User = { email: string; pendingEmail: string | null; status: string; emailVerifiedAt: Date | null; deletionScheduledFor: Date | null };

/**
 * Whether the email still applies, and the address the token is bound to (AuthToken.email). For the
 * notice to the previous address, `newEmail` is the address being moved to.
 */
function tokenTarget(type: EmailedTokenType, user: User, to: string): { email: string | null; newEmail?: string } | null {
  switch (type) {
    case "EMAIL_VERIFY":
      return user.email === to && !user.emailVerifiedAt && user.status !== "DELETED" ? { email: null } : null;
    case "PASSWORD_RESET":
      return user.email === to && user.status !== "DELETED" && user.status !== "SUSPENDED" ? { email: null } : null;
    case "EMAIL_CHANGE":
      return sameAddress(user.pendingEmail, to) && user.status !== "DELETED" && user.status !== "SUSPENDED" ? { email: to } : null;
    case "EMAIL_REVERT": {
      if (user.status === "DELETED") return null;
      // Still pending, or already confirmed (the account moved away from this address). Neither: the
      // change was cancelled or superseded, so there is nothing to undo.
      const newEmail = user.pendingEmail ?? (user.email !== to ? user.email : null);
      return newEmail ? { email: to, newEmail } : null;
    }
    case "ACCOUNT_RESTORE":
      // Only while the deletion is still pending; the link expires with the grace period.
      return user.email === to && user.status !== "DELETED" && !!user.deletionScheduledFor && user.deletionScheduledFor > new Date() ? { email: null } : null;
    case "APPEAL":
      // Only while the account is still suspended; lifting the suspension cancels the email.
      return user.email === to && user.status === "SUSPENDED" ? { email: null } : null;
  }
}

/**
 * Issues the token for this email, under the user's row lock (the same lock the credential changes
 * take). Returns null when the email no longer applies: cancelled meanwhile, the address changed,
 * already verified, the change or the deletion was cancelled, or the account can no longer use the link.
 * A restore link expires when the deletion grace period ends.
 */
async function issueTokenAndRender(row: OutboxRow, userId: string, type: EmailedTokenType): Promise<Rendered | null> {
  const token = randomToken(32);
  const tokenHash = sha256(token);
  const issued = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    const current = await tx.emailOutbox.findUnique({ where: { id: row.id }, select: { status: true } });
    if (current?.status !== "QUEUED") return null;
    const user = await tx.user.findUnique({ where: { id: userId }, select: { ...userSelect, deletionScheduledFor: true, suspensionReason: true } });
    const target = user && tokenTarget(type, user, row.to);
    if (!user || !target) return null;
    const expiresAt = type === "ACCOUNT_RESTORE" ? required(user.deletionScheduledFor, "account restore needs a scheduled deletion") : new Date(Date.now() + TOKEN_TTL_MS[type]);
    await tx.authToken.create({ data: { userId, type, tokenHash, email: target.email, expiresAt } });
    return { name: nameOf(user), newEmail: target.newEmail, expiresAt, reason: user.suspensionReason, locale: emailLocale(user.locale) };
  });
  if (issued === null) return null;
  const { name, newEmail, expiresAt, reason, locale } = issued;
  const tpl =
    type === "EMAIL_VERIFY" ? verifyEmailTemplate(name, token, locale)
    : type === "PASSWORD_RESET" ? resetPasswordTemplate(name, token, locale)
    : type === "EMAIL_CHANGE" ? emailChangeConfirmTemplate(name, token, locale)
    : type === "ACCOUNT_RESTORE" ? accountDeletionTemplate(name, token, expiresAt, locale)
    : type === "APPEAL" ? suspensionNoticeTemplate(name, reason ?? defaultSuspensionReason(locale), token, locale)
    : emailChangeNoticeTemplate(name, newEmail ?? "", token, locale);
  return { subject: tpl.subject, text: tpl.text, tokenHash };
}

/** Most recent outbox rows, newest first (read by the development-only /dev/mailbox page). */
export async function recentOutbox(take = 30) {
  return db.emailOutbox.findMany({ orderBy: { createdAt: "desc" }, take });
}
