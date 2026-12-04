import "server-only";
import { siteConfig } from "@/lib/constants";
import { env } from "../env";

const url = (path: string) => new URL(path, env().APP_URL).toString();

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

export function accountDeletionTemplate(name: string, token: string, eraseAt: Date) {
  const link = url(`/restore-account?token=${encodeURIComponent(token)}`);
  const when = eraseAt.toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });
  return {
    subject: `Your ${siteConfig.name} account will be deleted`,
    text: `Hi ${name},\n\nWe received your request to delete your account. It is deactivated now, and on ${when} (UTC) your profile, posts, messages and other personal data will be erased for good.\n\nChanged your mind? Keep your account with this link, or simply sign in again before then:\n\n${link}\n\nIf you didn't ask for this, use the link and then change your password.\n`,
    link,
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
    text: `Hi ${name},\n\nYour password was just changed and other sessions were signed out. If this wasn't you, reset your password immediately: ${url("/forgot-password")}\n`,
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

export function notificationDigestTemplate(name: string, items: { text: string; href: string }[]) {
  const lines = items.slice(0, 20).map((i) => `• ${i.text}\n  ${url(i.href)}`);
  const more = items.length > 20 ? `\n…and ${items.length - 20} more.` : "";
  return {
    subject: `${items.length} new update${items.length === 1 ? "" : "s"} on ${siteConfig.name}`,
    text: `Hi ${name},\n\n${lines.join("\n\n")}${more}\n\nManage email notifications: ${url("/settings/notifications")}\n`,
  };
}
