import "server-only";
import { z } from "zod";
import { allowedOriginsProblem, decodeEncryptionKey, productionSecurityProblem, signingSecretProblem, twoFactorPreviousKeyProblem } from "./env-secrets";

const bool = z
  .string()
  .optional()
  .transform((v) => (v === undefined ? undefined : ["1", "true", "yes"].includes(v.toLowerCase())));

/** Legal floor for the audit log: 6 months of access logs (Marco Civil da Internet, Lei 12.965/2014, art. 15), rounded up. */
export const AUDIT_LOG_MIN_RETENTION_DAYS = 183;

/** The `scheme://host[:port]` of an http(s) URL, or null when it is not one. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** An optional email address: empty or unset means "not configured". */
const optionalAddress = z
  .string()
  .optional()
  .default("")
  .transform((v) => v.trim())
  .refine((v) => v === "" || /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(v), { message: "must be an email address" });

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  // Whether search engines may index this deployment. Set it to false on staging and previews: robots.txt
  // then disallows everything, the sitemap is empty and every page answers `X-Robots-Tag: noindex`.
  // Parsed exactly like deploy/Caddyfile and the compose default read it, so the app and Caddy never disagree:
  // unset or empty means true, the literal `false` means false, and anything else fails at startup.
  SITE_INDEXABLE: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z
      .enum(["true", "false"], { message: "must be true or false (lower case, as deploy/Caddyfile matches it)" })
      .optional()
      .transform((v) => v !== "false"),
  ),
  // Extra origins (comma-separated, e.g. preview deployments) accepted by the CSRF origin check besides APP_URL.
  ALLOWED_ORIGINS: z
    .string()
    .optional()
    .default("")
    .transform((v, ctx) => {
      const origins: string[] = [];
      for (const entry of v.split(",").map((s) => s.trim()).filter(Boolean)) {
        const origin = originOf(entry);
        if (!origin) {
          ctx.addIssue({ code: "custom", message: `"${entry}" is not an http(s) origin` });
          return z.NEVER;
        }
        origins.push(origin);
      }
      return origins;
    }),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  // Connection pool per process (src/server/db.ts). Size it so (app instances + workers) x max stays
  // below the database's max_connections, with room for migrations and admin sessions.
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(0).default(5_000),
  // Per-session server limits in milliseconds; 0 = don't set it (the server/role default applies).
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).default(15_000),
  DATABASE_IDLE_TX_TIMEOUT_MS: z.coerce.number().int().min(0).default(10_000),
  REQUIRE_EMAIL_VERIFICATION: bool.default(true),
  // Absolute session lifetime: a session never outlives this, however active.
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  // Idle timeout: a session unused for this long expires (activity slides it forward, up to the TTL).
  SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  // 32-byte key (base64 or 64 hex characters) that encrypts TOTP secrets at rest with AES-256-GCM.
  // Required in production; development and test fall back to a fixed, public key.
  TWO_FACTOR_ENCRYPTION_KEY: z.string().optional().default(""),
  // The key being rotated out: only read (never written with), until `npm run security:reencrypt-2fa` has
  // re-encrypted every secret under TWO_FACTOR_ENCRYPTION_KEY. Empty outside a rotation.
  TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: z.string().optional().default(""),
  // Days a deleted account can still be restored (cancel link, or signing in) before it is erased.
  ACCOUNT_DELETION_GRACE_DAYS: z.coerce.number().int().min(1).max(30).default(14),
  SMTP_URL: z.string().optional().default(""),
  MAIL_FROM: z.string().default("BeeHub <no-reply@collabhub.local>"),
  // "log" records emails in the outbox without sending (development and test environments).
  // Production only accepts it when set explicitly; otherwise it requires SMTP_URL and a real MAIL_FROM.
  MAIL_TRANSPORT: z.enum(["smtp", "log"]).optional(),
  // Local development only: keep the rendered body of sent emails in the outbox, for /dev/mailbox.
  // Verification and reset bodies hold live bearer links, so it is off by default and refused in production.
  MAIL_STORE_BODIES: bool.default(false),
  // Address members can write to for help: Reply-To of every email, and the "contact support" address in
  // emails and pages. Production requires a real address (not the local default) unless MAIL_TRANSPORT=log.
  // An empty value (SUPPORT_EMAIL=) counts as unset.
  SUPPORT_EMAIL: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().trim().email("SUPPORT_EMAIL must be an email address").default("support@collabhub.local"),
  ),
  // HMAC key for the one-click unsubscribe links in notification digests (src/server/mail/unsubscribe.ts).
  // Production requires 32+ characters unless MAIL_TRANSPORT=log; development and test use a fixed public key.
  UNSUBSCRIBE_SECRET: z.string().optional().default(""),
  // Optional team addresses (src/lib/contact.ts, the /contact page). Each falls back to SUPPORT_EMAIL; the
  // contact form forwards each message to the address of its category.
  ABUSE_EMAIL: optionalAddress,
  PRIVACY_EMAIL: optionalAddress,
  SECURITY_EMAIL: optionalAddress,
  // Bearer token for POST /api/webhooks/email-events (bounces and complaints). Empty disables the endpoint.
  EMAIL_WEBHOOK_SECRET: z.string().optional().default(""),
  // Standard Webhooks signing secret (`whsec_...`) of a provider that signs its bounce/complaint webhooks
  // (POST /api/webhooks/email-events/resend). Empty disables those endpoints.
  EMAIL_WEBHOOK_SIGNING_SECRET: z.string().optional().default(""),
  UPLOAD_DIR: z.string().default("./storage/uploads"),
  UPLOAD_MAX_MB: z.coerce.number().positive().max(20).default(5),
  // Image storage per member (the re-encoded files they own, attached or not); 0 disables the limit.
  UPLOAD_QUOTA_MB: z.coerce.number().min(0).default(200),
  // Number of images per member (attached or not); 0 disables the limit.
  UPLOAD_QUOTA_FILES: z.coerce.number().int().min(0).default(1000),
  // Where uploaded media is stored: "local" (UPLOAD_DIR) or "s3" (any S3-compatible bucket; see README).
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  S3_BUCKET: z.string().optional().default(""),
  S3_REGION: z.string().optional().default(""),
  S3_ENDPOINT: z.string().optional().default(""),
  S3_FORCE_PATH_STYLE: bool.default(false),
  S3_ACCESS_KEY_ID: z.string().optional().default(""),
  S3_SECRET_ACCESS_KEY: z.string().optional().default(""),
  // Audit log entries older than this many days are deleted daily (the purge-audit-log task); 0 keeps them forever.
  // The audit log holds the access logs (sign-ins with IP), which Marco Civil (Lei 12.965/2014, art. 15)
  // requires keeping for at least 6 months, so any other value must be at least AUDIT_LOG_MIN_RETENTION_DAYS.
  // An empty value (AUDIT_LOG_RETENTION_DAYS=) counts as unset.
  AUDIT_LOG_RETENTION_DAYS: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.coerce
      .number()
      .int()
      .max(3650)
      .default(365)
      .refine((d) => d === 0 || d >= AUDIT_LOG_MIN_RETENTION_DAYS, {
        message: `must be 0 (keep forever) or at least ${AUDIT_LOG_MIN_RETENTION_DAYS} days: access logs must be kept for 6 months (Marco Civil da Internet, art. 15)`,
      }),
  ),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  SCRYPT_FAST: bool.default(false),
  CRON_SECRET: z.string().optional().default(""),
  // Bearer token for GET /api/metrics (Prometheus text). Empty disables the endpoint and DB query timing.
  METRICS_TOKEN: z.string().optional().default(""),
  // Test environments only (e2e): run background jobs in the request right after they are enqueued,
  // so no worker process is needed. Real deployments run `npm run worker` or POST /api/cron/run-jobs.
  JOBS_INLINE: bool.default(false),
  // Reverse proxies in front of the app that append to X-Forwarded-For; 0 ignores the header.
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  // Cloudflare Turnstile bot challenge (signup, password reset, repeated failed logins). On only when both are set.
  TURNSTILE_SITE_KEY: z.string().optional().default(""),
  TURNSTILE_SECRET_KEY: z.string().optional().default(""),
  // Reject passwords found in the Have I Been Pwned corpus (k-anonymity range lookup; fails open).
  PWNED_PASSWORDS_CHECK: bool.default(true),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

/** Domains that can never receive real mail (placeholders, reserved and local names). */
const PLACEHOLDER_MAIL_DOMAINS = /(^|\.)(example\.(com|org|net)|localhost|local|invalid|test|example)$/i;

/** The bare address of a `Name <addr>` or `addr` sender string, or null when it is not an address. */
export function mailFromAddress(from: string): string | null {
  const m = /<([^<>\s]+)>\s*$/.exec(from.trim()) ?? /^([^<>\s]+)$/.exec(from.trim());
  const addr = m?.[1] ?? "";
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr) ? addr : null;
}

export { decodeEncryptionKey };

/** The first contact address (SUPPORT_EMAIL, ABUSE_EMAIL, …) set to a placeholder or local domain, for production. */
export function contactAddressProblem(data: Pick<Env, "SUPPORT_EMAIL" | "ABUSE_EMAIL" | "PRIVACY_EMAIL" | "SECURITY_EMAIL">): string | null {
  for (const name of ["SUPPORT_EMAIL", "ABUSE_EMAIL", "PRIVACY_EMAIL", "SECURITY_EMAIL"] as const) {
    const value = data[name];
    if (value && PLACEHOLDER_MAIL_DOMAINS.test(value.split("@")[1] ?? "")) {
      return `${name} must be a real address people can write to in production, not an example or local one (got ${value})`;
    }
  }
  return null;
}

/** Parses and validates an environment (pure; `env()` applies it to `process.env`). */
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const data = parsed.data;
  if (data.TWO_FACTOR_ENCRYPTION_KEY.trim() && !decodeEncryptionKey(data.TWO_FACTOR_ENCRYPTION_KEY)) {
    throw new Error("Invalid environment configuration: TWO_FACTOR_ENCRYPTION_KEY must be 32 bytes, as base64 or 64 hex characters (generate one with: openssl rand -base64 32)");
  }
  const previousKey = twoFactorPreviousKeyProblem(data.TWO_FACTOR_ENCRYPTION_KEY, data.TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS);
  if (previousKey) throw new Error(`Invalid environment configuration: ${previousKey}`);
  const signing = signingSecretProblem(data.EMAIL_WEBHOOK_SIGNING_SECRET);
  if (signing) throw new Error(`Invalid environment configuration: ${signing}`);
  // Production checks depend on the deployment, so they run at start-up, not at build time.
  if (data.NODE_ENV === "production" && source.NEXT_PHASE !== "phase-production-build") {
    // Missing https, placeholder or short secrets (src/server/env-secrets.ts; docs/PRODUCTION.md).
    const security = productionSecurityProblem(source, data.APP_URL) ?? allowedOriginsProblem(data.ALLOWED_ORIGINS);
    if (security) throw new Error(`Invalid environment configuration: ${security}`);
    if (data.STORAGE_DRIVER === "s3" && (!data.S3_BUCKET.trim() || !data.S3_REGION.trim())) {
      throw new Error("Invalid environment configuration: S3_BUCKET and S3_REGION must be set when STORAGE_DRIVER=s3");
    }
    if (!data.S3_ACCESS_KEY_ID.trim() !== !data.S3_SECRET_ACCESS_KEY.trim()) {
      throw new Error("Invalid environment configuration: set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither to use the default AWS credential chain");
    }
    if (!data.TURNSTILE_SITE_KEY.trim() !== !data.TURNSTILE_SECRET_KEY.trim()) {
      throw new Error("Invalid environment configuration: set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY to turn on the bot challenge, or neither to leave it off");
    }
    if (data.MAIL_STORE_BODIES) {
      throw new Error("Invalid environment configuration: MAIL_STORE_BODIES is for local development only; it stores live verification and reset links in the database");
    }
    // The safe proxy setting depends on the deployment, so production must state it.
    const hops = source.TRUSTED_PROXY_HOPS;
    if (hops === undefined || hops.trim() === "") {
      throw new Error("Invalid environment configuration: TRUSTED_PROXY_HOPS must be set in production (0 when no reverse proxy appends X-Forwarded-For, otherwise the number of proxies)");
    }
    // Without delivery, verification and reset links would be silently lost. MAIL_TRANSPORT=log is the
    // deliberate opt-out for test environments.
    if (data.MAIL_TRANSPORT !== "log") {
      if (!data.SMTP_URL.trim()) {
        throw new Error("Invalid environment configuration: SMTP_URL must be set in production (or MAIL_TRANSPORT=log for a test environment that must not send email)");
      }
      const addr = mailFromAddress(data.MAIL_FROM);
      if (!addr || PLACEHOLDER_MAIL_DOMAINS.test(addr.split("@")[1] ?? "")) {
        throw new Error("Invalid environment configuration: MAIL_FROM must be a real address on your verified sending domain in production, not the example or local default");
      }
      // Bulk-sender rules (RFC 8058 one-click unsubscribe) and a reachable support address.
      // (productionSecurityProblem already refused a weak UNSUBSCRIBE_SECRET; here it must also be set.)
      if (!data.UNSUBSCRIBE_SECRET.trim()) {
        throw new Error("Invalid environment configuration: UNSUBSCRIBE_SECRET must be set in production; generate one with: openssl rand -base64 32");
      }
      if (!source.SUPPORT_EMAIL?.trim() || PLACEHOLDER_MAIL_DOMAINS.test(data.SUPPORT_EMAIL.split("@")[1] ?? "")) {
        throw new Error("Invalid environment configuration: SUPPORT_EMAIL must be set in production to a real address members can write to, not the example or local default");
      }
    }
    // SUPPORT_EMAIL has a local default; only an address the operator actually set is checked here.
    const contact = contactAddressProblem({ ...data, SUPPORT_EMAIL: source.SUPPORT_EMAIL?.trim() ? data.SUPPORT_EMAIL : "" });
    if (contact) throw new Error(`Invalid environment configuration: ${contact}`);
  }
  return data;
}

export function env(): Env {
  if (cached) return cached;
  cached = parseEnv(process.env);
  return cached;
}

export const isProduction = () => env().NODE_ENV === "production";

/** The configured support address (SUPPORT_EMAIL), for "contact support" in emails and pages. */
export const supportEmail = () => env().SUPPORT_EMAIL;
