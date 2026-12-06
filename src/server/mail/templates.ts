import "server-only";
import type { NotificationType } from "@/generated/prisma/enums";
import { siteConfig } from "@/lib/constants";
import { formatterFor } from "@/lib/format";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/i18n/locales";
import { en, type Messages } from "@/lib/i18n/messages/en";
import { ptBR } from "@/lib/i18n/messages/pt-BR";
import { fill } from "@/lib/i18n/text";
import { env, supportEmail } from "../env";

/**
 * Plain-text emails, in the recipient's language (I18N-05): the outbox passes the saved
 * `User.locale`, and anything else (unset, unknown) falls back to English. The copy lives in
 * `notices.email` (src/lib/i18n/messages/notices.ts).
 */
const catalogs: Record<Locale, Messages> = { en, "pt-BR": ptBR };

/** The recipient's saved language, or English. */
export function emailLocale(saved: string | null | undefined): Locale {
  return isLocale(saved) ? saved : DEFAULT_LOCALE;
}

/** What a suspension notice says when the moderator gave no reason. */
export function defaultSuspensionReason(locale: Locale) {
  return catalogs[locale].notices.moderation.defaultReason;
}

const url = (path: string) => new URL(path, env().APP_URL).toString();
const site = siteConfig.name;
const copy = (locale: Locale) => catalogs[locale].notices.email;
/** Fills a template with the values every email can use, plus its own. */
const render = (template: string, values: Record<string, string> = {}) =>
  fill(template, { site, contact: url("/contact"), forgot: url("/forgot-password"), login: url("/login"), ...values });

export function verifyEmailTemplate(name: string, token: string, locale: Locale = DEFAULT_LOCALE) {
  const link = url(`/verify-email?token=${encodeURIComponent(token)}`);
  const c = copy(locale).verify;
  return { subject: render(c.subject), text: render(c.text, { name, link }), link };
}

export function resetPasswordTemplate(name: string, token: string, locale: Locale = DEFAULT_LOCALE) {
  const link = url(`/reset-password?token=${encodeURIComponent(token)}`);
  const c = copy(locale).reset;
  return { subject: render(c.subject), text: render(c.text, { name, link }), link };
}

export function suspensionNoticeTemplate(name: string, reason: string, token: string, locale: Locale = DEFAULT_LOCALE) {
  const link = url(`/appeal?token=${encodeURIComponent(token)}`);
  const c = copy(locale).suspension;
  return { subject: render(c.subject), text: render(c.text, { name, reason, link }), link };
}

export function accountDeletionTemplate(name: string, token: string, eraseAt: Date, locale: Locale = DEFAULT_LOCALE) {
  const link = url(`/restore-account?token=${encodeURIComponent(token)}`);
  const when = eraseAt.toLocaleString(locale === "en" ? "en-GB" : locale, { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });
  const c = copy(locale).deletion;
  return { subject: render(c.subject), text: render(c.text, { name, when, link }), link };
}

export function suspensionAppealUpheldTemplate(name: string, note: string | null, locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale).appealUpheld;
  return { subject: render(c.subject), text: render(c.text, { name }) + (note ? fill(c.note, { note }) : "") };
}

export function deletionCancelledTemplate(name: string, locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale).deletionCancelled;
  return { subject: render(c.subject), text: render(c.text, { name, settings: url("/settings/data") }) };
}

export function passwordChangedTemplate(name: string, locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale);
  return { subject: render(c.passwordChanged.subject), text: render(c.passwordChanged.text, { name, help: render(c.help) }) };
}

export function failedLoginsTemplate(name: string, locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale).failedLogins;
  return { subject: render(c.subject), text: render(c.text, { name }) };
}

export function signupAttemptTemplate(name: string, locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale).signupAttempt;
  return { subject: render(c.subject), text: render(c.text, { name }) };
}

/** Unsubscribe links of a digest: every notification email, and one per category the digest contains. */
export type DigestUnsubscribe = { all: string; categories: { type: NotificationType; url: string }[] };

/**
 * The digest's frame (greeting, category names, unsubscribe lines) is in the recipient's language. Each
 * item's text is the notification's stored snapshot, in whatever language it was written in.
 */
export function notificationDigestTemplate(name: string, items: { text: string; href: string }[], unsubscribe: DigestUnsubscribe, locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale).digest;
  const labels = catalogs[locale].settings.notifications.types;
  const fmt = formatterFor(locale);
  const lines = items.slice(0, 20).map((i) => `• ${i.text}\n  ${url(i.href)}`);
  const more = items.length > 20 ? `\n${fill(c.more, { count: fmt.number(items.length - 20) })}` : "";
  const perCategory = unsubscribe.categories.map((cat) => `  ${labels[cat.type]}: ${cat.url}`).join("\n");
  return {
    subject: render(fmt.count(items.length, c.subject)),
    text:
      `${fill(c.greeting, { name })}\n\n${lines.join("\n\n")}${more}\n\n` +
      `${c.why}\n` +
      `${c.perCategory}\n${perCategory}\n` +
      `${fill(c.all, { url: unsubscribe.all })}\n` +
      `${fill(c.manage, { url: url("/settings/notifications") })}\n` +
      `${fill(c.questions, { email: supportEmail() })}\n`,
  };
}

/** Shows enough of an address to recognize it without spelling it out: "an***@example.test". */
export function maskEmail(email: string) {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email.slice(0, Math.min(2, at - 1))}***${email.slice(at)}`;
}

export function emailChangeConfirmTemplate(name: string, token: string, locale: Locale = DEFAULT_LOCALE) {
  const link = url(`/confirm-email-change?token=${encodeURIComponent(token)}`);
  const c = copy(locale).emailChangeConfirm;
  return { subject: render(c.subject), text: render(c.text, { name, link }), link };
}

export function emailChangeNoticeTemplate(name: string, newEmail: string, token: string, locale: Locale = DEFAULT_LOCALE) {
  const link = url(`/revert-email-change?token=${encodeURIComponent(token)}`);
  const c = copy(locale).emailChangeNotice;
  return { subject: render(c.subject), text: render(c.text, { name, email: maskEmail(newEmail), link }), link };
}

export function emailChangeRevertedTemplate(locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale).emailChangeReverted;
  return { subject: render(c.subject), text: render(c.text, { support: supportEmail() }) };
}

export function emailInUseTemplate(locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale).emailInUse;
  return { subject: render(c.subject), text: render(c.text) };
}

/**
 * Staff recovered the account (docs/ops/account-recovery.md). `addressRemoved`: this address is no longer
 * the account's (the notice to the previous address of a replaced one). Never says why, nor the new address.
 */
export function accountRecoveredTemplate(name: string, opts: { addressRemoved: boolean; twoFactorOff: boolean }, locale: Locale = DEFAULT_LOCALE) {
  const c = copy(locale).recovered;
  const changes = [c.sessions, ...(opts.twoFactorOff ? [c.twoFactorOff] : []), ...(opts.addressRemoved ? [c.addressRemoved] : [])];
  const next = opts.addressRemoved ? c.nextRemoved : render(c.nextReset);
  return { subject: render(c.subject), text: render(c.text, { name, changes: changes.join("; "), next }) };
}
