import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { NotificationType } from "@/generated/prisma/enums";
import { env } from "../env";

/**
 * Signed one-click unsubscribe tokens (RFC 8058) for notification digests. Pure: no database.
 *
 * A token names one user and one scope (a notification type, or ALL for every notification email),
 * carries an expiry, and is signed with HMAC-SHA256 under UNSUBSCRIBE_SECRET with a purpose label, so
 * it can do nothing but turn email off for that user and scope. Format: `<userId>.<scope>.<exp>.<sig>`
 * (cuid ids, scope names and the expiry in seconds contain no dot; the signature is base64url).
 * Rotating UNSUBSCRIBE_SECRET invalidates the links in emails already sent; the page then points to
 * the notification settings.
 */

export type UnsubscribeScope = NotificationType | "ALL";

/** Long enough for an old digest in someone's inbox to still work; short enough that leaked links die. */
export const UNSUBSCRIBE_TOKEN_TTL_MS = 365 * 24 * 3600 * 1000;

const PURPOSE = "beehub:email-unsubscribe:v1";
/** Public, development and test only: production refuses to send email without UNSUBSCRIBE_SECRET (src/server/env.ts). */
const DEV_KEY = "development-only-unsubscribe-key-not-secret";
const MAX_TOKEN_LENGTH = 256;
const SCOPES = new Set<string>([...Object.values(NotificationType), "ALL"]);

const key = () => env().UNSUBSCRIBE_SECRET.trim() || DEV_KEY;
const sign = (payload: string) => createHmac("sha256", key()).update(`${PURPOSE}\n${payload}`).digest("base64url");

export function isUnsubscribeScope(value: string): value is UnsubscribeScope {
  return SCOPES.has(value);
}

export function createUnsubscribeToken(userId: string, scope: UnsubscribeScope, now = Date.now()): string {
  if (!/^[A-Za-z0-9_-]+$/.test(userId)) throw new Error("Unexpected user id format");
  const payload = `${userId}.${scope}.${Math.floor((now + UNSUBSCRIBE_TOKEN_TTL_MS) / 1000)}`;
  return `${payload}.${sign(payload)}`;
}

/** The user and scope of a valid, unexpired token; null for anything else (malformed, forged, expired). */
export function verifyUnsubscribeToken(token: unknown, now = Date.now()): { userId: string; scope: UnsubscribeScope } | null {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return null;
  const m = /^([A-Za-z0-9_-]+)\.([A-Z_]+)\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return null;
  const [, userId, scope, exp, sig] = m as unknown as [string, string, string, string, string];
  const expected = Buffer.from(sign(`${userId}.${scope}.${exp}`));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (!isUnsubscribeScope(scope) || Number(exp) * 1000 < now) return null;
  return { userId, scope };
}

const appUrl = (path: string) => new URL(path, env().APP_URL).toString();

/** The page a person opens from the email body: it explains and asks for one click (GET never changes anything). */
export const unsubscribePageUrl = (token: string) => appUrl(`/unsubscribe?token=${encodeURIComponent(token)}`);

/** The RFC 8058 endpoint for the `List-Unsubscribe` header: mailbox providers POST `List-Unsubscribe=One-Click` to it. */
export const unsubscribeEndpointUrl = (token: string) => appUrl(`/api/email/unsubscribe?token=${encodeURIComponent(token)}`);

/** Headers that make a digest one-click unsubscribable (RFC 2369 and RFC 8058). */
export function listUnsubscribeHeaders(token: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubscribeEndpointUrl(token)}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
