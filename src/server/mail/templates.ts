import "server-only";
import type { NotificationType } from "@/generated/prisma/enums";
import { notificationTypeLabels, siteConfig } from "@/lib/constants";
import { env, supportEmail } from "../env";

const url = (path: string) => new URL(path, env().APP_URL).toString();

/** Closing line of security emails: where to get help (the /contact page lists every team address). */
const help = () => `Need help, or didn't ask for this? Contact us: ${url("/contact")}`;

export function verifyEmailTemplate(name: string, token: string) {
  const link = url(`/verify-email?token=${encodeURIComponent(token)}`);
  return {
    subject: `Confirm your email for ${siteConfig.name}`,
    text: `Hi ${name},\n\nConfirm your email address to start publishing, applying and messaging on ${siteConfig.name}:\n\n${link}\n\nThis link expires in 48 hours. If you didn't create an account, you can ignore this message.\n`,
    link,
  };
}

export function resetPasswordTemplate(name: string, token: string) {
  const link = url(`/reset-password?token=${encodeURIComponent(token)}`);
  return {
    subject: `Reset your ${siteConfig.name} password`,
    text: `Hi ${name},\n\nSomeone (hopefully you) asked to reset your password. Use this link within 1 hour:\n\n${link}\n\nIf you didn't ask for this, you can ignore this email; your password stays the same.\n`,
    link,
  };
}

export function suspensionNoticeTemplate(name: string, reason: string, token: string) {
  const link = url(`/appeal?token=${encodeURIComponent(token)}`);
  return {
    subject: `Your ${siteConfig.name} account was suspended`,
    text: `Hi ${name},\n\nOur moderators suspended your ${siteConfig.name} account.\n\nReason: ${reason}\n\nIf you think this is a mistake, you can appeal within 30 days:\n\n${link}\n\nAnother moderator will review your appeal.\n`,
    link,
  };
}

export function accountDeletionTemplate(name: string, token: string, eraseAt: Date) {
  const link = url(`/restore-account?token=${encodeURIComponent(token)}`);
  const when = eraseAt.toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });
  return {
    subject: `Your ${siteConfig.name} account will be deleted`,
    text: `Hi ${name},\n\nWe received your request to delete your account. It is deactivated now, and on ${when} (UTC) your profile, posts, messages and other personal data will be erased for good.\n\nChanged your mind? Keep your account with this link, or simply sign in again before then:\n\n${link}\n\nIf you didn't ask for this, use the link and then change your password.\n`,
    link,
  };
}

export function suspensionAppealUpheldTemplate(name: string, note: string | null) {
  return {
    subject: `Your ${siteConfig.name} appeal was reviewed`,
    text: `Hi ${name},\n\nA moderator reviewed your appeal and the suspension of your account stays in place.${note ? `\n\nNote from the moderator: ${note}` : ""}\n`,
  };
}

export function deletionCancelledTemplate(name: string) {
  return {
    subject: `Your ${siteConfig.name} account will not be deleted`,
    text: `Hi ${name},\n\nSomeone signed in to your account, so its scheduled deletion was cancelled and the account is active again. If you still want to delete it, request it again from Settings: ${url("/settings/data")}\n\nIf this sign-in wasn't you, reset your password immediately: ${url("/forgot-password")}\n`,
  };
}

export function passwordChangedTemplate(name: string) {
  return {
    subject: `Your ${siteConfig.name} password was changed`,
    text: `Hi ${name},\n\nYour password was just changed and other sessions were signed out. If this wasn't you, reset your password immediately: ${url("/forgot-password")}\n\n${help()}\n`,
  };
}

export function failedLoginsTemplate(name: string) {
  return {
    subject: `Failed sign-in attempts on your ${siteConfig.name} account`,
    text: `Hi ${name},

Someone tried several times to sign in to your account with a wrong password, so further attempts are being slowed down. If this wasn't you, consider changing your password: ${url("/forgot-password")}
`,
  };
}

export function signupAttemptTemplate(name: string) {
  return {
    subject: `Someone tried to sign up to ${siteConfig.name} with your email`,
    text: `Hi ${name},

Someone just tried to create a ${siteConfig.name} account with this email address. You already have an account, so nothing changed.

If it was you, sign in instead: ${url("/login")}
Forgot your password? Reset it here: ${url("/forgot-password")}

If it wasn't you, you can ignore this email.
`,
  };
}

/** Unsubscribe links of a digest: every notification email, and one per category the digest contains. */
export type DigestUnsubscribe = { all: string; categories: { type: NotificationType; url: string }[] };

export function notificationDigestTemplate(name: string, items: { text: string; href: string }[], unsubscribe: DigestUnsubscribe) {
  const lines = items.slice(0, 20).map((i) => `• ${i.text}\n  ${url(i.href)}`);
  const more = items.length > 20 ? `\n…and ${items.length - 20} more.` : "";
  const perCategory = unsubscribe.categories.map((c) => `  ${notificationTypeLabels[c.type]}: ${c.url}`).join("\n");
  return {
    subject: `${items.length} new update${items.length === 1 ? "" : "s"} on ${siteConfig.name}`,
    text:
      `Hi ${name},\n\n${lines.join("\n\n")}${more}\n\n` +
      `You get this summary because you turned on email for these notifications.\n` +
      `Stop emails about one kind of update:\n${perCategory}\n` +
      `Unsubscribe from all notification emails: ${unsubscribe.all}\n` +
      `Manage email notifications: ${url("/settings/notifications")}\n` +
      `Questions? Write to ${supportEmail()}\n`,
  };
}

/** Shows enough of an address to recognize it without spelling it out: "an***@example.test". */
export function maskEmail(email: string) {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email.slice(0, Math.min(2, at - 1))}***${email.slice(at)}`;
}

export function emailChangeConfirmTemplate(name: string, token: string) {
  const link = url(`/confirm-email-change?token=${encodeURIComponent(token)}`);
  return {
    subject: `Confirm your new email for ${siteConfig.name}`,
    text: `Hi ${name},\n\nConfirm that you want to use this address for your ${siteConfig.name} account:\n\n${link}\n\nYour account keeps its current email until you confirm. This link expires in 24 hours. If you didn't ask for this, you can ignore this message.\n`,
    link,
  };
}

export function emailChangeNoticeTemplate(name: string, newEmail: string, token: string) {
  const link = url(`/revert-email-change?token=${encodeURIComponent(token)}`);
  return {
    subject: `Your ${siteConfig.name} email is being changed`,
    text: `Hi ${name},\n\nSomeone signed in to your account asked to change its email to ${maskEmail(newEmail)}. The change takes effect once it is confirmed from that address.\n\nIf this wasn't you, use this link to keep (or restore) this address, sign out every session and set a new password:\n\n${link}\n\nThe link works for 7 days, even after the change was confirmed. If it was you, there is nothing to do.\n`,
    link,
  };
}

export function emailChangeRevertedTemplate() {
  return {
    subject: `A ${siteConfig.name} account no longer uses this email`,
    text: `Hi,\n\nThe owner of a ${siteConfig.name} account that was recently moved to this address used the link sent to its previous address to undo the change. This address is no longer linked to that account, and every session was signed out.\n\nIf you think this is a mistake, contact support at ${supportEmail()} or ${url("/contact")}.\n`,
  };
}

export function emailInUseTemplate() {
  return {
    subject: `Someone tried to use this email on ${siteConfig.name}`,
    text: `Hi,\n\nSomeone asked to move their ${siteConfig.name} account to this address, but it already belongs to an account, so nothing changed.\n\nIf that was you, sign in with this address instead: ${url("/login")}\nIf it wasn't, you can ignore this message.\n`,
  };
}

/**
 * Staff recovered the account (docs/ops/account-recovery.md). `addressRemoved`: this address is no longer
 * the account's (the notice to the previous address of a replaced one). Never says why, nor the new address.
 */
export function accountRecoveredTemplate(name: string, opts: { addressRemoved: boolean; twoFactorOff: boolean }) {
  const changes = [
    "every session was signed out and the password was cleared",
    ...(opts.twoFactorOff ? ["two-factor authentication is off until you turn it on again"] : []),
    ...(opts.addressRemoved ? ["this email address is no longer linked to the account"] : []),
  ];
  const next = opts.addressRemoved
    ? "The account's new address received a link to set a new password."
    : `We sent a separate email with a link to set a new password. It works for 1 hour; after that, request a new one here: ${url("/forgot-password")}`;
  return {
    subject: `Your ${siteConfig.name} account was recovered by our team`,
    text: `Hi ${name},\n\nAt the request of someone who said they own this account, and after checking their identity, an administrator recovered it: ${changes.join("; ")}.\n\n${next}\n\nIf you didn't ask for this, contact us immediately so we can lock the account: ${url("/contact")}\n`,
  };
}
