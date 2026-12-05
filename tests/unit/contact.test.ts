import { describe, expect, it } from "vitest";
import { DEFAULT_SUPPORT_EMAIL, SUPPORT_CATEGORIES, resolveContactAddresses } from "@/lib/contact";
import { accountRecoverySchema, supportRequestSchema } from "@/lib/validation";
import { parseEnv } from "@/server/env";
import { checkBot, HONEYPOT_FIELD } from "@/server/security/bot-check";
import { SupportCategory } from "@/generated/prisma/enums";

const prod = {
  DATABASE_URL: "postgresql://x",
  NODE_ENV: "production",
  TRUSTED_PROXY_HOPS: "0",
  // Fake test key, built at run time: 32 non-text bytes, so the production check accepts it.
  TWO_FACTOR_ENCRYPTION_KEY: Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 13 + 7) % 256)).toString("base64"),
  SMTP_URL: "smtps://u:p@smtp.provider.net:465",
  MAIL_FROM: "BeeHub <no-reply@mail.beehub.app>",
  // Fake test HMAC key, built at run time like the 2FA key above.
  UNSUBSCRIBE_SECRET: Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 29 + 3) % 256)).toString("base64"),
};
const make = (extra: Record<string, string | undefined>) => ({ ...prod, ...extra }) as unknown as NodeJS.ProcessEnv;
const dev = (extra: Record<string, string> = {}) => ({ DATABASE_URL: "postgresql://x", NODE_ENV: "development", ...extra }) as unknown as NodeJS.ProcessEnv;

describe("contact addresses", () => {
  it("falls back to SUPPORT_EMAIL, then to the local default", () => {
    expect(resolveContactAddresses({})).toEqual({ support: DEFAULT_SUPPORT_EMAIL, abuse: DEFAULT_SUPPORT_EMAIL, privacy: DEFAULT_SUPPORT_EMAIL, security: DEFAULT_SUPPORT_EMAIL });
    expect(resolveContactAddresses({ SUPPORT_EMAIL: "help@beehub.app", PRIVACY_EMAIL: " dpo@beehub.app ", ABUSE_EMAIL: "" })).toEqual({
      support: "help@beehub.app", abuse: "help@beehub.app", privacy: "dpo@beehub.app", security: "help@beehub.app",
    });
  });

  it("maps every SupportCategory to a channel", () => {
    expect(Object.keys(SUPPORT_CATEGORIES).sort()).toEqual(Object.values(SupportCategory).sort());
  });

  it("is required in production with real email delivery, and exempt with MAIL_TRANSPORT=log", () => {
    expect(() => parseEnv(make({}))).toThrow(/SUPPORT_EMAIL must be set/);
    expect(parseEnv(make({ SUPPORT_EMAIL: "help@beehub.app" })).SUPPORT_EMAIL).toBe("help@beehub.app");
    expect(() => parseEnv(make({ MAIL_TRANSPORT: "log", SMTP_URL: "" }))).not.toThrow();
    expect(() => parseEnv(make({ NEXT_PHASE: "phase-production-build" }))).not.toThrow();
  });

  it.each(["SUPPORT_EMAIL", "ABUSE_EMAIL", "PRIVACY_EMAIL", "SECURITY_EMAIL"])("refuses a placeholder %s in production", (name) => {
    expect(() => parseEnv(make({ SUPPORT_EMAIL: "help@beehub.app", [name]: "team@example.com" }))).toThrow(new RegExp(`${name} must be (set in production to )?a real address`));
    expect(() => parseEnv(make({ MAIL_TRANSPORT: "log", SUPPORT_EMAIL: "help@beehub.app", [name]: "team@beehub.local" }))).toThrow(new RegExp(name));
  });

  it("rejects malformed addresses in every environment; an empty SUPPORT_EMAIL takes the local default", () => {
    expect(() => parseEnv(dev({ SUPPORT_EMAIL: "not an address" }))).toThrow(/SUPPORT_EMAIL/);
    expect(() => parseEnv(dev({ ABUSE_EMAIL: "abuse@" }))).toThrow(/ABUSE_EMAIL/);
    expect(parseEnv(dev({ SUPPORT_EMAIL: "  " })).SUPPORT_EMAIL).toBe("support@collabhub.local");
    expect(parseEnv(dev({ ABUSE_EMAIL: "  " })).ABUSE_EMAIL).toBe("");
    expect(parseEnv(dev({ SUPPORT_EMAIL: "help@beehub.local" })).SUPPORT_EMAIL).toBe("help@beehub.local");
  });
});

describe("contact form input", () => {
  const base = { category: "SUPPORT", name: "Ana", email: "Ana@Example.test", subject: "Question", message: "How do I invite someone to my project team?" };

  it("normalizes the sender and strips control characters from one-line fields", () => {
    const r = supportRequestSchema.parse({ ...base, subject: "Hi\r\nBcc: victim@x.test", url: "" });
    expect(r.email).toBe("ana@example.test");
    expect(r.subject).not.toMatch(/[\r\n]/);
    expect(r.url).toBeUndefined();
  });

  it("requires the link for takedown notices, and only http(s) links", () => {
    const takedown = supportRequestSchema.safeParse({ ...base, category: "TAKEDOWN", url: "" });
    expect(takedown.success).toBe(false);
    expect(takedown.error?.issues[0]?.path).toEqual(["url"]);
    expect(supportRequestSchema.safeParse({ ...base, category: "TAKEDOWN", url: "https://beehub.app/posts/1" }).success).toBe(true);
    expect(supportRequestSchema.safeParse({ ...base, url: "javascript:alert(1)" }).success).toBe(false);
  });

  it("refuses unknown categories, empty names and very short messages", () => {
    expect(supportRequestSchema.safeParse({ ...base, category: "OTHER" }).success).toBe(false);
    expect(supportRequestSchema.safeParse({ ...base, name: " " }).success).toBe(false);
    expect(supportRequestSchema.safeParse({ ...base, message: "help" }).success).toBe(false);
  });
});

describe("bot check hook", () => {
  it("rejects a filled honeypot and accepts an empty one", async () => {
    const fd = new FormData();
    expect(await checkBot(fd)).toEqual({ ok: true });
    fd.set(HONEYPOT_FIELD, "");
    expect(await checkBot(fd)).toEqual({ ok: true });
    fd.set(HONEYPOT_FIELD, "https://spam.example");
    expect(await checkBot(fd)).toEqual({ ok: false, reason: "honeypot" });
  });
});

describe("account recovery form", () => {
  const base = { userId: "u1", confirmUsername: "bia", reason: "Ticket #1: owner answered the reply to the address on file.", identityVerified: "on", code: "123456" };

  it("needs something to recover, the identity confirmation and a code", () => {
    expect(accountRecoverySchema.safeParse(base).success).toBe(false);
    const twoFactor = accountRecoverySchema.parse({ ...base, resetTwoFactor: "on" });
    expect(twoFactor.resetTwoFactor).toBe(true);
    expect(twoFactor.newEmail).toBeUndefined();
    expect(accountRecoverySchema.parse({ ...base, newEmail: "New@Example.test" })).toMatchObject({ resetTwoFactor: false, newEmail: "new@example.test" });
    expect(accountRecoverySchema.safeParse({ ...base, resetTwoFactor: "on", identityVerified: "" }).success).toBe(false);
    expect(accountRecoverySchema.safeParse({ ...base, resetTwoFactor: "on", code: "" }).success).toBe(false);
    expect(accountRecoverySchema.safeParse({ ...base, resetTwoFactor: "on", reason: "short" }).success).toBe(false);
  });
});
