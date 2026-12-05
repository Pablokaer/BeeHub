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

export function notificationDigestTemplate(name: string, items: { text: string; href: string }[]) {
  const lines = items.slice(0, 20).map((i) => `• ${i.text}\n  ${url(i.href)}`);
  const more = items.length > 20 ? `\n…and ${items.length - 20} more.` : "";
  return {
    subject: `${items.length} new update${items.length === 1 ? "" : "s"} on ${siteConfig.name}`,
    text: `Hi ${name},\n\n${lines.join("\n\n")}${more}\n\nManage email notifications: ${url("/settings/notifications")}\n`,
  };
}
