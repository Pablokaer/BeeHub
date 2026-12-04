import "server-only";
import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((v) => (v === undefined ? undefined : ["1", "true", "yes"].includes(v.toLowerCase())));

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  REQUIRE_EMAIL_VERIFICATION: bool.default(true),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  // 32-byte key (base64 or 64 hex characters) that encrypts TOTP secrets at rest with AES-256-GCM.
  // Required in production; development and test fall back to a fixed, public key.
  TWO_FACTOR_ENCRYPTION_KEY: z.string().optional().default(""),
  SMTP_URL: z.string().optional().default(""),
  MAIL_FROM: z.string().default("BeeHub <no-reply@collabhub.local>"),
  // "log" records emails in the outbox without sending (development and test environments).
  // Production only accepts it when set explicitly; otherwise it requires SMTP_URL and a real MAIL_FROM.
  MAIL_TRANSPORT: z.enum(["smtp", "log"]).optional(),
  // Bearer token for POST /api/webhooks/email-events (bounces and complaints). Empty disables the endpoint.
  EMAIL_WEBHOOK_SECRET: z.string().optional().default(""),
  UPLOAD_DIR: z.string().default("./storage/uploads"),
  UPLOAD_MAX_MB: z.coerce.number().positive().max(20).default(5),
  // Where uploaded media is stored: "local" (UPLOAD_DIR) or "s3" (any S3-compatible bucket; see README).
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  S3_BUCKET: z.string().optional().default(""),
  S3_REGION: z.string().optional().default(""),
  S3_ENDPOINT: z.string().optional().default(""),
  S3_FORCE_PATH_STYLE: bool.default(false),
  S3_ACCESS_KEY_ID: z.string().optional().default(""),
  S3_SECRET_ACCESS_KEY: z.string().optional().default(""),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  SCRYPT_FAST: bool.default(false),
  CRON_SECRET: z.string().optional().default(""),
  // Test environments only (e2e): run background jobs in the request right after they are enqueued,
  // so no worker process is needed. Real deployments run `npm run worker` or POST /api/cron/run-jobs.
  JOBS_INLINE: bool.default(false),
  // Reverse proxies in front of the app that append to X-Forwarded-For; 0 ignores the header.
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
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

/** A 32-byte key given as 64 hex characters or base64(url), or null when it is anything else. */
export function decodeEncryptionKey(raw: string): Buffer | null {
  const value = raw.trim();
  if (/^[0-9a-f]{64}$/i.test(value)) return Buffer.from(value, "hex");
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, "base64");
  return buf.length === 32 ? buf : null;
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
  // Production checks depend on the deployment, so they run at start-up, not at build time.
  if (data.NODE_ENV === "production" && source.NEXT_PHASE !== "phase-production-build") {
    if (data.STORAGE_DRIVER === "s3" && (!data.S3_BUCKET.trim() || !data.S3_REGION.trim())) {
      throw new Error("Invalid environment configuration: S3_BUCKET and S3_REGION must be set when STORAGE_DRIVER=s3");
    }
    if (!data.S3_ACCESS_KEY_ID.trim() !== !data.S3_SECRET_ACCESS_KEY.trim()) {
      throw new Error("Invalid environment configuration: set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither to use the default AWS credential chain");
    }
    // Without it, TOTP secrets would be encrypted with the public development key.
    if (!data.TWO_FACTOR_ENCRYPTION_KEY.trim()) {
      throw new Error("Invalid environment configuration: TWO_FACTOR_ENCRYPTION_KEY must be set in production (generate one with: openssl rand -base64 32)");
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
      if (!addr || PLACEHOLDER_MAIL_DOMAINS.test(addr.split("@")[1]!)) {
        throw new Error("Invalid environment configuration: MAIL_FROM must be a real address on your verified sending domain in production, not the example or local default");
      }
    }
  }
  return data;
}

export function env(): Env {
  if (cached) return cached;
  cached = parseEnv(process.env);
  return cached;
}

export const isProduction = () => env().NODE_ENV === "production";
