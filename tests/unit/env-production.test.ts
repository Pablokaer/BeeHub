import { describe, expect, it } from "vitest";
import { parseEnv } from "@/server/env";
import { appUrlProblem, isPlaceholderSecret, secretProblem, serverActionsKeyProblem, twoFactorKeyProblem } from "@/server/env-secrets";

const STRONG = "q3Jx9vT0mZ8wK1sB7nR4yH6pL2cF5dGaU0eW8iO3tYk="; // openssl rand -base64 32
const KEY_32 = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 13 + 7) % 256)).toString("base64");

const base = {
  DATABASE_URL: "postgresql://x",
  NODE_ENV: "production",
  TRUSTED_PROXY_HOPS: "0",
  APP_URL: "https://beehub.app",
  SMTP_URL: "smtps://u:p@smtp.provider.net:465",
  MAIL_FROM: "BeeHub <no-reply@mail.beehub.app>",
  TWO_FACTOR_ENCRYPTION_KEY: KEY_32,
  UNSUBSCRIBE_SECRET: STRONG,
  SUPPORT_EMAIL: "support@beehub.app",
};
const make = (extra: Record<string, string | undefined>) => ({ ...base, ...extra }) as unknown as NodeJS.ProcessEnv;

describe("TWO_FACTOR_ENCRYPTION_KEY in production", () => {
  it("is required, and refuses placeholders and keys that spell out text", () => {
    expect(twoFactorKeyProblem(KEY_32)).toBeNull();
    expect(twoFactorKeyProblem("")).toMatch(/must be set/);
    // The examples once committed for the local stack and e2e (base64 of readable phrases).
    expect(twoFactorKeyProblem("bG9jYWwtc3RhY2stdHdvLWZhY3Rvci1rZXktMzJieXQ=")).toMatch(/placeholder/);
    expect(twoFactorKeyProblem("ZTJlLW9ubHktdHdvLWZhY3Rvci1rZXktMzItYnl0ZXM=")).toMatch(/placeholder/);
    expect(twoFactorKeyProblem("a".repeat(64))).toMatch(/placeholder/);
    expect(twoFactorKeyProblem(Buffer.alloc(32, 1).toString("base64"))).toMatch(/placeholder/);
    expect(() => parseEnv(make({ TWO_FACTOR_ENCRYPTION_KEY: Buffer.from("x".repeat(32)).toString("base64") }))).toThrow(/TWO_FACTOR_ENCRYPTION_KEY is a placeholder/);
    expect(() => parseEnv(make({ TWO_FACTOR_ENCRYPTION_KEY: undefined }))).toThrow(/TWO_FACTOR_ENCRYPTION_KEY must be set/);
  });
});

describe("production configuration", () => {
  it("accepts an https APP_URL with generated secrets", () => {
    const env = parseEnv(make({ CRON_SECRET: STRONG, EMAIL_WEBHOOK_SECRET: STRONG, NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: KEY_32 }));
    expect(env.CRON_SECRET).toBe(STRONG);
  });

  it("accepts empty optional secrets, which disable their endpoints", () => {
    expect(() => parseEnv(make({ CRON_SECRET: "", EMAIL_WEBHOOK_SECRET: "" }))).not.toThrow();
  });

  it("refuses an http APP_URL but accepts the loopback default", () => {
    expect(() => parseEnv(make({ APP_URL: "http://beehub.app" }))).toThrow(/APP_URL must use https/);
    expect(() => parseEnv(make({ APP_URL: undefined }))).not.toThrow(); // default http://localhost:3000 is loopback
  });

  it("refuses an http ALLOWED_ORIGINS entry but accepts https and loopback", () => {
    expect(() => parseEnv(make({ ALLOWED_ORIGINS: "https://pr-7.preview.beehub.app,http://pr-8.preview.beehub.app" }))).toThrow(/ALLOWED_ORIGINS must use https/);
    expect(parseEnv(make({ ALLOWED_ORIGINS: "https://pr-7.preview.beehub.app,http://localhost:3001" })).ALLOWED_ORIGINS).toEqual([
      "https://pr-7.preview.beehub.app",
      "http://localhost:3001",
    ]);
  });

  it.each(["http://localhost:3000", "http://127.0.0.1:3100", "http://[::1]:3000", "https://beehub.app"])("allows %s", (url) => {
    expect(appUrlProblem(url)).toBeNull();
  });

  it.each(["http://beehub.app", "http://10.0.0.5:3000", "http://localhost.evil.com", "ftp://beehub.app"])("rejects %s", (url) => {
    expect(appUrlProblem(url)).toMatch(/https/);
  });

  it.each(["change-me", "changeme", "CHANGE_ME_PLEASE_0123456789abcdefghijkl", "your-cron-secret-goes-here-0123456789", "secret", "x".repeat(40)])(
    "refuses the placeholder CRON_SECRET %s",
    (value) => expect(() => parseEnv(make({ CRON_SECRET: value }))).toThrow(/CRON_SECRET is a placeholder/),
  );

  it("refuses a short CRON_SECRET or EMAIL_WEBHOOK_SECRET", () => {
    expect(() => parseEnv(make({ CRON_SECRET: "Zk4q9Lm2Wp7" }))).toThrow(/CRON_SECRET must be at least 32/);
    expect(() => parseEnv(make({ EMAIL_WEBHOOK_SECRET: "Zk4q9Lm2Wp7" }))).toThrow(/EMAIL_WEBHOOK_SECRET must be at least 32/);
  });

  it("refuses the compose placeholder and malformed Server Actions keys", () => {
    expect(() => parseEnv(make({ NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: "change-me-to-a-32-byte-base64-key" }))).toThrow(/NEXT_SERVER_ACTIONS_ENCRYPTION_KEY is a placeholder/);
    expect(serverActionsKeyProblem("not base64 at all, really!")).toMatch(/base64/);
    expect(serverActionsKeyProblem(Buffer.from("0123456789abcdefghij").toString("base64"))).toMatch(/16, 24 or 32-byte/); // 20 bytes
  });

  it.each([16, 24, 32])("accepts a %i-byte Server Actions key", (n) => {
    const key = Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + 11) % 256)).toString("base64");
    expect(serverActionsKeyProblem(key)).toBeNull();
  });

  it("is exempt during next build and outside production", () => {
    const bad = { APP_URL: "http://beehub.app", CRON_SECRET: "change-me" };
    expect(() => parseEnv(make({ ...bad, NEXT_PHASE: "phase-production-build" }))).not.toThrow();
    expect(() => parseEnv(make({ ...bad, NODE_ENV: "development" }))).not.toThrow();
  });

  it("refuses a placeholder S3 secret key, but not a real one or the default credential chain", () => {
    const s3 = { STORAGE_DRIVER: "s3", S3_BUCKET: "media", S3_REGION: "eu-west-1", S3_ACCESS_KEY_ID: "AKIA2EXAMPLEID" };
    expect(() => parseEnv(make({ ...s3, S3_SECRET_ACCESS_KEY: "minioadmin" }))).toThrow(/S3_SECRET_ACCESS_KEY is a placeholder/);
    expect(() => parseEnv(make({ ...s3, S3_SECRET_ACCESS_KEY: "your-s3-secret-here" }))).toThrow(/S3_SECRET_ACCESS_KEY is a placeholder/);
    expect(() => parseEnv(make({ ...s3, S3_SECRET_ACCESS_KEY: STRONG }))).not.toThrow();
    expect(() => parseEnv(make({ STORAGE_DRIVER: "s3", S3_BUCKET: "media", S3_REGION: "eu-west-1" }))).not.toThrow();
  });

  it("refuses Cloudflare's Turnstile test secret, but not a real one or an unset challenge", () => {
    const site = "not-a-real-site-key";
    expect(() => parseEnv(make({ TURNSTILE_SITE_KEY: site, TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA" }))).toThrow(/TURNSTILE_SECRET_KEY is a placeholder/);
    expect(() => parseEnv(make({ TURNSTILE_SITE_KEY: site, TURNSTILE_SECRET_KEY: "not-a-real-turnstile-secret-for-tests" }))).not.toThrow();
    expect(() => parseEnv(make({ TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: "" }))).not.toThrow();
    expect(() => parseEnv(make({ TURNSTILE_SITE_KEY: site, TURNSTILE_SECRET_KEY: "" }))).toThrow(/set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY/);
  });

  it("applies the secret rules to METRICS_TOKEN", () => {
    expect(() => parseEnv(make({ METRICS_TOKEN: "change-me" }))).toThrow(/METRICS_TOKEN is a placeholder/);
    expect(() => parseEnv(make({ METRICS_TOKEN: "Zk4q9Lm2Wp7" }))).toThrow(/METRICS_TOKEN must be at least 32/);
    expect(() => parseEnv(make({ METRICS_TOKEN: STRONG }))).not.toThrow();
    expect(() => parseEnv(make({ METRICS_TOKEN: "" }))).not.toThrow();
  });

  it("refuses an ambiguous CSP_REPORT_ONLY", () => {
    expect(() => parseEnv(make({ CSP_REPORT_ONLY: "yes" }))).toThrow(/CSP_REPORT_ONLY must be true, false or empty/);
    for (const v of ["true", "false", ""]) expect(() => parseEnv(make({ CSP_REPORT_ONLY: v }))).not.toThrow();
  });

  it("still refuses main's other production settings", () => {
    expect(() => parseEnv(make({ MAIL_STORE_BODIES: "true" }))).toThrow(/MAIL_STORE_BODIES/);
    expect(() => parseEnv(make({ STORAGE_DRIVER: "s3", S3_BUCKET: "media", S3_REGION: "eu-west-1", S3_SECRET_ACCESS_KEY: STRONG }))).toThrow(/both S3_ACCESS_KEY_ID/);
    expect(() => parseEnv(make({ DATABASE_POOL_MAX: "0" }))).toThrow(/DATABASE_POOL_MAX/);
  });

  it("reports a required secret that is missing", () => {
    expect(secretProblem("SOME_KEY", "", { required: true })).toMatch(/SOME_KEY must be set/);
    expect(secretProblem("SOME_KEY", undefined)).toBeNull();
  });

  it("does not flag generated secrets as placeholders", () => {
    expect(isPlaceholderSecret(STRONG)).toBe(false);
    expect(isPlaceholderSecret(KEY_32)).toBe(false);
  });
});
