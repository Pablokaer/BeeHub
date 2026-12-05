import { REDACT_MAX_INPUT, redactSecrets } from "./redact";

/**
 * Redaction applied by the logger (src/server/logger.ts) to every line, so logs carry no personal
 * data or secrets but errors keep enough detail to debug.
 *
 * - Field level: values under denylisted keys (addresses, IPs, names, credentials, and free text such
 *   as bodies and notes) are replaced by "[redacted]", at any depth.
 * - Text level: every other string is passed through `scrubText` (URLs, plain and percent-encoded email
 *   addresses, token/code/sig/key parameters, bearer tokens, JWTs and public IP addresses are stripped).
 * - Errors: kept as name, code, message and stack, all scrubbed, the stack capped at 2 KB (`scrubError`).
 */

export const REDACTED = "[redacted]";

/** Keys whose values are never logged (compared case-insensitively, without `_` or `-`). */
const DENY_EXACT = new Set([
  "ip",
  "ipaddress",
  "remoteaddress",
  "useragent",
  "address",
  "name",
  "displayname",
  "username",
  "handle",
  "title",
  "note",
  "details",
  "description",
  "comment",
  "body",
  "html",
  "text",
  "content",
  "subject",
  "bio",
  "headers",
  // One-time second-factor codes (TOTP and recovery codes, SEC-09).
  "code",
  "codes",
  "otp",
]);
/**
 * Key fragments that mark a credential, an address or a client IP, e.g. `email`, `newEmail`, `resetToken`,
 * `smtpPassword`, `phoneNumber`, `clientIp`, `x-forwarded-for`, and two-factor material such as
 * `recoveryCodes`, `totpSecret`, `otpauthUri` and `TWO_FACTOR_ENCRYPTION_KEY`.
 */
const DENY_PART = /email|password|passwd|secret|token|cookie|authorization|apikey|credential|session|phone|forwardedfor|recoverycode|totp|otpauth|encryptionkey|(client|real|remote|user|source|peer)ip$/;
/** One-way digests are safe to log and useful to correlate (e.g. `emailHash` on throttled logins). */
const ALLOW_SUFFIX = /(hash|digest)$/;

export function isDeniedKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[_-]/g, "");
  if (ALLOW_SUFFIX.test(k)) return false;
  return DENY_EXACT.has(k) || DENY_PART.test(k);
}

/** IPv4 addresses outside loopback, private and link-local ranges (those identify infrastructure, not people). */
function isPublicIpv4(ip: string): boolean {
  const [a, b = NaN] = ip.split(".").map(Number);
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 169 && b === 254) return false;
  return true;
}

const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;
// Candidate IPv6 (and IPv4-mapped IPv6); a match counts only with "::" or at least three colons, so
// clock times (12:34:56) and file:line:col positions are kept.
const IPV6 = /(?<![\w:.])(?:[0-9a-f]{0,4}:){2,7}(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]{1,4})?(?![\w:.])/gi;
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
// Percent-encoded addresses in query strings and logged paths (ana%40example.org).
const ENCODED_EMAIL = /[^\s@<>"'(),;:/%?&=]+(?:%[0-9a-f]{2}[^\s@<>"'(),;:/%?&=]*)*%40[^\s@<>"'(),;:/?&=]+/gi;
// Query parameters that carry one-time codes, signatures and keys (redactSecrets covers token, password, secret).
const SECRET_PARAM = /\b(code|sig|signature|key)=[^\s&"'<>]+/gi;
const MAX_STACK = 2048;
const JWT = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;

/** `redactSecrets` plus what only matters in logs: bearer tokens, JWTs and client IP addresses. */
export function scrubText(text: string): string {
  return redactSecrets(text.slice(0, REDACT_MAX_INPUT).replace(ENCODED_EMAIL, "[address]"))
    .replace(SECRET_PARAM, "$1=[redacted]")
    .replace(JWT, "[jwt]")
    .replace(BEARER, "$1 [redacted]")
    .replace(IPV6, (m) => {
      if (m === "::1" || m === "::") return m;
      return m.includes("::") || m.split(":").length > 3 ? "[ip]" : m;
    })
    .replace(IPV4, (ip) => (isPublicIpv4(ip) ? "[ip]" : ip));
}

export type ScrubbedError = { name: string; message: string; stack?: string; code?: string };

/** An error as it may be logged or sent to an error tracker: scrubbed message and stack, no other properties. */
export function scrubError(err: unknown): ScrubbedError {
  if (!(err instanceof Error)) return { name: "NonError", message: scrubText(String(err)).slice(0, 1000) };
  const code = (err as { code?: unknown }).code;
  return {
    name: err.name,
    message: scrubText(err.message).slice(0, 1000),
    ...(err.stack ? { stack: scrubText(err.stack).slice(0, MAX_STACK) } : {}),
    ...(typeof code === "string" || typeof code === "number" ? { code: String(code).slice(0, 50) } : {}),
  };
}

const MAX_DEPTH = 6;

/**
 * Redacts one log field value: denylisted keys, strings, errors, arrays and plain objects, at any depth.
 * `seen` holds the objects on the current path only, so a value shared by two branches is logged twice
 * and only a real cycle becomes "[circular]".
 */
export function redactValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Error) return scrubError(value);
  if (value instanceof Date) return value;
  if (seen.has(value)) return "[circular]";
  if (depth >= MAX_DEPTH) return "[truncated]";
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1, seen));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isDeniedKey(k) && v != null ? REDACTED : redactValue(v, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/** Redacts the fields of one log line. `err` is always serialized as a scrubbed error. */
export function redactFields(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k === "err") out[k] = scrubError(v);
    else out[k] = isDeniedKey(k) && v != null ? REDACTED : redactValue(v);
  }
  return out;
}
