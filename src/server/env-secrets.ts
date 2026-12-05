/**
 * Production checks for secrets and the public URL (pure; `parseEnv` applies them at start-up).
 * Kept apart from the schema so new secrets can reuse `secretProblem`.
 */

/** Shortest bearer secret accepted in production (`openssl rand -base64 32` gives 44 characters). */
export const MIN_SECRET_LENGTH = 32;

/** Words that mark a value copied from an example or a placeholder rather than generated. */
const PLACEHOLDER = /change[-_. ]?me|replace[-_. ]?me|placeholder|example|your[-_. ]|insert[-_. ]|fixme|dummy|sample|default|minioadmin|^(secret|password|passw0rd|token|key|test|dev|admin|x+|0+|1234\d*)$/i;

/** True for values that look like a placeholder: known words, or too few distinct characters. */
export function isPlaceholderSecret(value: string): boolean {
  const v = value.trim();
  return PLACEHOLDER.test(v) || new Set(v).size < 8;
}

/**
 * Why `value` is not acceptable for the secret `name` in production, or null when it is.
 * An empty value is accepted unless `required`: these secrets disable their endpoint when empty.
 */
export function secretProblem(name: string, value: string | undefined, { required = false } = {}): string | null {
  const v = (value ?? "").trim();
  if (!v) return required ? `${name} must be set in production` : null;
  if (isPlaceholderSecret(v)) return `${name} is a placeholder; generate one with: openssl rand -base64 32`;
  if (v.length < MIN_SECRET_LENGTH) return `${name} must be at least ${MIN_SECRET_LENGTH} characters; generate one with: openssl rand -base64 32`;
  return null;
}

/** Why the Server Actions key is unusable, or null. Next.js needs base64 for a 16, 24 or 32-byte AES key. */
export function serverActionsKeyProblem(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null; // Next.js then uses the key generated at build time, which suits a single image.
  const name = "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY";
  if (isPlaceholderSecret(v)) return `${name} is a placeholder; generate one with: openssl rand -base64 32`;
  const bytes = /^[A-Za-z0-9+/]+={0,2}$/.test(v) && v.length % 4 === 0 ? Buffer.from(v, "base64").length : 0;
  if (![16, 24, 32].includes(bytes)) return `${name} must be base64 for a 16, 24 or 32-byte key; generate one with: openssl rand -base64 32`;
  return null;
}

/**
 * Why the S3 secret key is unusable, or null. Empty is fine (the AWS SDK default credential chain applies).
 * No length rule: providers issue keys of different lengths, but a default or documentation key is refused.
 */
export function s3SecretProblem(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  return isPlaceholderSecret(v) ? "S3_SECRET_ACCESS_KEY is a placeholder (a default or example key); use the key issued for the bucket" : null;
}

/**
 * Why the Turnstile secret key is unusable in production, or null. Empty is fine (the bot challenge is off).
 * Refuses placeholders, which include Cloudflare's published test secrets (`1x0000…AA` always passes).
 */
export function turnstileSecretProblem(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  return isPlaceholderSecret(v) ? "TURNSTILE_SECRET_KEY is a placeholder or a Cloudflare test key; use the secret of your Turnstile widget" : null;
}

/** A 32-byte key given as 64 hex characters or base64(url), or null when it is anything else. */
export function decodeEncryptionKey(raw: string): Buffer | null {
  const value = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(value)) return Buffer.from(value, "hex");
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, "base64");
  return buf.length === 32 ? buf : null;
}

/**
 * Why the key that encrypts TOTP secrets at rest is unusable in production, or null. Required: without it
 * secrets would be encrypted with the public development key. Refuses placeholders, and keys whose bytes
 * are all printable text (base64 of a typed phrase, like the local-stack example): 32 random bytes from
 * `openssl rand` practically never are. Malformed keys are refused in every environment by parseEnv.
 */
export function twoFactorKeyProblem(value: string | undefined, name = "TWO_FACTOR_ENCRYPTION_KEY"): string | null {
  const v = (value ?? "").trim();
  if (!v) return `${name} must be set in production (generate one with: openssl rand -base64 32)`;
  const key = decodeEncryptionKey(v);
  if (!key) return null; // parseEnv reports the format
  if (isPlaceholderSecret(v) || key.every((b) => b >= 0x20 && b < 0x7f) || new Set(key).size < 8) {
    return `${name} is a placeholder; generate one with: openssl rand -base64 32`;
  }
  return null;
}

/** The HMAC key of a Standard Webhooks signing secret (`whsec_` + base64 of 16+ bytes), or null when malformed. */
export function decodeSigningSecret(secret: string): Buffer | null {
  const m = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret.trim());
  if (!m?.[1]) return null;
  const key = Buffer.from(m[1], "base64");
  return key.length >= 16 ? key : null;
}

/** Why EMAIL_WEBHOOK_SIGNING_SECRET is unusable, or null. Empty disables the signed provider endpoints. */
export function signingSecretProblem(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v || decodeSigningSecret(v)) return null;
  return "EMAIL_WEBHOOK_SIGNING_SECRET must be the provider's signing secret, `whsec_` followed by base64 (copy it from the provider's webhook settings)";
}

/**
 * Why TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS is unusable in any environment, or null. Optional (empty outside a
 * rotation); when set it must be a well-formed key and differ from the current one, which must be set too
 * (otherwise new secrets would go under the public development key while the real one sits unused).
 */
export function twoFactorPreviousKeyProblem(current: string | undefined, previous: string | undefined): string | null {
  const name = "TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS";
  const p = (previous ?? "").trim();
  if (!p) return null;
  const prevKey = decodeEncryptionKey(p);
  if (!prevKey) return `${name} must be 32 bytes, as base64 or 64 hex characters (the key being rotated out)`;
  const c = (current ?? "").trim();
  if (!c) return `${name} is set but TWO_FACTOR_ENCRYPTION_KEY is not; set the new key in TWO_FACTOR_ENCRYPTION_KEY`;
  const curKey = decodeEncryptionKey(c);
  if (curKey && curKey.equals(prevKey)) return `${name} is the same key as TWO_FACTOR_ENCRYPTION_KEY; set it to the old key, or leave it empty`;
  return null;
}

/** Why CSP_REPORT_ONLY is ambiguous, or null. Anything but "true" enforces the policy, so a typo must not pass silently. */
export function cspReportOnlyProblem(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  if (v === "" || v === "true" || v === "false") return null;
  return `CSP_REPORT_ONLY must be true, false or empty (got "${v}")`;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Why APP_URL is unsafe in production, or null. Plain http is accepted only on this machine (local stack, e2e). */
export function appUrlProblem(appUrl: string): string | null {
  const url = new URL(appUrl);
  if (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) return null;
  return `APP_URL must use https in production (got ${url.origin}); session cookies are Secure and links in emails must not be sent in clear`;
}

/** Why an ALLOWED_ORIGINS entry is unsafe in production, or null: like APP_URL, https only (http on loopback). */
export function allowedOriginsProblem(origins: readonly string[]): string | null {
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) {
      return `ALLOWED_ORIGINS must use https in production (got ${url.origin}); the CSRF check would trust a page served in clear`;
    }
  }
  return null;
}

/** The first production problem with the public URL, the secrets and the security switches in `source`, or null. */
export function productionSecurityProblem(source: NodeJS.ProcessEnv, appUrl: string): string | null {
  return (
    appUrlProblem(appUrl) ??
    secretProblem("CRON_SECRET", source.CRON_SECRET) ??
    secretProblem("EMAIL_WEBHOOK_SECRET", source.EMAIL_WEBHOOK_SECRET) ??
    secretProblem("METRICS_TOKEN", source.METRICS_TOKEN) ??
    secretProblem("UNSUBSCRIBE_SECRET", source.UNSUBSCRIBE_SECRET) ??
    serverActionsKeyProblem(source.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY) ??
    s3SecretProblem(source.S3_SECRET_ACCESS_KEY) ??
    turnstileSecretProblem(source.TURNSTILE_SECRET_KEY) ??
    twoFactorKeyProblem(source.TWO_FACTOR_ENCRYPTION_KEY) ??
    ((source.TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS ?? "").trim() ? twoFactorKeyProblem(source.TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS, "TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS") : null) ??
    cspReportOnlyProblem(source.CSP_REPORT_ONLY)
  );
}
