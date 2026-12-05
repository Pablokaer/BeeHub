import { describe, expect, it } from "vitest";
import {
  emailWebhookAdapter, mapPostmark, mapResend, verifyBasicPassword, verifyBearer, verifyStandardWebhook, type WebhookRequest,
} from "@/server/mail/webhook-adapters";
import { decodeSigningSecret, signingSecretProblem } from "@/server/env-secrets";
import { parseEnv } from "@/server/env";
import { webhookFixture } from "../fixtures/email-webhooks";
import { FAKE_SIGNING_SECRET, signedHeaders } from "../fixtures/email-webhooks/sign";

const SECRET = "fake-webhook-secret-for-unit-tests-0123";
const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
const NOW = Date.UTC(2026, 11, 5, 10, 30);
const req = (rawBody: string, headers: Record<string, string>, signing = FAKE_SIGNING_SECRET, nowMs = NOW): WebhookRequest => ({
  headers: new Headers(headers), rawBody, secrets: { EMAIL_WEBHOOK_SECRET: SECRET, EMAIL_WEBHOOK_SIGNING_SECRET: signing }, nowMs,
});
const json = (name: string) => JSON.parse(webhookFixture(name)) as unknown;

describe("bearer and basic-auth verifiers", () => {
  it("accept the secret, 401 without credentials, 403 for a wrong one or when disabled", () => {
    expect(verifyBearer(`Bearer ${SECRET}`, SECRET)).toEqual({ ok: true });
    expect(verifyBearer(null, SECRET)).toEqual({ ok: false, status: 401 });
    expect(verifyBearer(basic("a", SECRET), SECRET)).toEqual({ ok: false, status: 401 });
    expect(verifyBearer("Bearer nope", SECRET)).toEqual({ ok: false, status: 403 });
    expect(verifyBearer(`Bearer ${SECRET}`, "")).toEqual({ ok: false, status: 403 });

    expect(verifyBasicPassword(basic("beehub", SECRET), SECRET)).toEqual({ ok: true });
    expect(verifyBasicPassword(basic("anyone", SECRET), SECRET)).toEqual({ ok: true });
    expect(verifyBasicPassword(null, SECRET)).toEqual({ ok: false, status: 401 });
    expect(verifyBasicPassword(`Bearer ${SECRET}`, SECRET)).toEqual({ ok: false, status: 401 });
    expect(verifyBasicPassword(`Basic ${Buffer.from("no-colon").toString("base64")}`, SECRET)).toEqual({ ok: false, status: 401 });
    expect(verifyBasicPassword(basic("beehub", `${SECRET}x`), SECRET)).toEqual({ ok: false, status: 403 });
    expect(verifyBasicPassword(basic(SECRET, "wrong"), SECRET)).toEqual({ ok: false, status: 403 });
    expect(verifyBasicPassword(basic("beehub", SECRET), "")).toEqual({ ok: false, status: 403 });
  });
});

describe("Standard Webhooks verifier", () => {
  const body = webhookFixture("resend-complained");
  const ts = NOW / 1000;

  it("accepts a valid svix-* or webhook-* signature, including among several", () => {
    expect(verifyStandardWebhook(req(body, signedHeaders(body, { timestamp: ts })))).toEqual({ ok: true });
    expect(verifyStandardWebhook(req(body, signedHeaders(body, { timestamp: ts, prefix: "webhook" })))).toEqual({ ok: true });
    const h = signedHeaders(body, { timestamp: ts });
    h["svix-signature"] = `v1,${Buffer.alloc(32).toString("base64")} v2,abc ${h["svix-signature"]}`;
    expect(verifyStandardWebhook(req(body, h))).toEqual({ ok: true });
  });

  it("refuses missing headers (401), a tampered body, another key, a stale or future timestamp (403)", () => {
    expect(verifyStandardWebhook(req(body, {}))).toEqual({ ok: false, status: 401 });
    const h = signedHeaders(body, { timestamp: ts });
    expect(verifyStandardWebhook(req(body.replace("complainer", "someone-else"), h))).toEqual({ ok: false, status: 403 });
    expect(verifyStandardWebhook(req(body, { ...h, "svix-id": "msg_other" }))).toEqual({ ok: false, status: 403 });
    const other = `whsec_${Buffer.from("another-fake-key-for-tests-only!").toString("base64")}`;
    expect(verifyStandardWebhook(req(body, signedHeaders(body, { timestamp: ts, secret: other })))).toEqual({ ok: false, status: 403 });
    expect(verifyStandardWebhook(req(body, signedHeaders(body, { timestamp: ts - 301 })))).toEqual({ ok: false, status: 403 });
    expect(verifyStandardWebhook(req(body, signedHeaders(body, { timestamp: ts + 301 })))).toEqual({ ok: false, status: 403 });
    expect(verifyStandardWebhook(req(body, { ...h, "svix-timestamp": "soon" }))).toEqual({ ok: false, status: 403 });
    expect(verifyStandardWebhook(req(body, { ...h, "svix-signature": h["svix-signature"]!.replace("v1,", "v2,") }))).toEqual({ ok: false, status: 403 });
  });

  it("is disabled (403) without a usable signing secret", () => {
    const h = signedHeaders(body, { timestamp: ts });
    expect(verifyStandardWebhook(req(body, h, ""))).toEqual({ ok: false, status: 403 });
    expect(verifyStandardWebhook(req(body, h, "not-a-whsec-secret"))).toEqual({ ok: false, status: 403 });
  });
});

describe("signing secret format", () => {
  it("needs whsec_ and base64 of at least 16 bytes; parseEnv refuses a malformed value in any environment", () => {
    expect(decodeSigningSecret(FAKE_SIGNING_SECRET)?.length).toBe(32);
    expect(decodeSigningSecret("whsec_c2hvcnQ=")).toBeNull();
    expect(decodeSigningSecret("whsec_not base64!")).toBeNull();
    expect(signingSecretProblem("")).toBeNull();
    expect(signingSecretProblem(FAKE_SIGNING_SECRET)).toBeNull();
    expect(signingSecretProblem("change-me")).toMatch(/whsec_/);
    const dev = { DATABASE_URL: "postgresql://x", NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv;
    expect(() => parseEnv({ ...dev, EMAIL_WEBHOOK_SIGNING_SECRET: "change-me" })).toThrow(/EMAIL_WEBHOOK_SIGNING_SECRET/);
    expect(parseEnv({ ...dev, EMAIL_WEBHOOK_SIGNING_SECRET: FAKE_SIGNING_SECRET }).EMAIL_WEBHOOK_SIGNING_SECRET).toBe(FAKE_SIGNING_SECRET);
    expect(parseEnv(dev).EMAIL_WEBHOOK_SIGNING_SECRET).toBe("");
  });
});

describe("Postmark mapping (fixtures)", () => {
  it("maps hard bounces as permanent, soft bounces as not, complaints, and ignores other records", () => {
    expect(mapPostmark(json("postmark-hard-bounce"))).toEqual([{ type: "bounce", email: "Gone.Member@bounce.test", permanent: true }]);
    expect(mapPostmark(json("postmark-soft-bounce"))).toEqual([{ type: "bounce", email: "full.mailbox@bounce.test", permanent: false }]);
    expect(mapPostmark(json("postmark-spam-complaint"))).toEqual([{ type: "complaint", email: "complainer@complaint.test" }]);
    expect(mapPostmark(json("postmark-delivery"))).toEqual([]);
  });
  it("treats BadEmailAddress as permanent and Blocked as not; drops a malformed address; null for a non-Postmark body", () => {
    expect(mapPostmark({ RecordType: "Bounce", Type: "BadEmailAddress", Email: "x@y.test" })).toEqual([{ type: "bounce", email: "x@y.test", permanent: true }]);
    expect(mapPostmark({ RecordType: "Bounce", Type: "Blocked", Email: "x@y.test" })).toEqual([{ type: "bounce", email: "x@y.test", permanent: false }]);
    expect(mapPostmark({ RecordType: "Bounce", Type: "HardBounce", Email: "not-an-address" })).toEqual([]);
    expect(mapPostmark({ events: [] })).toBeNull();
    expect(mapPostmark([])).toBeNull();
  });
});

describe("Resend mapping (fixtures)", () => {
  it("maps permanent and transient bounces, complaints, and ignores other events", () => {
    expect(mapResend(json("resend-bounced-permanent"))).toEqual([{ type: "bounce", email: "Gone.Member@bounce.test", permanent: true }]);
    expect(mapResend(json("resend-bounced-transient"))).toEqual([{ type: "bounce", email: "full.mailbox@bounce.test", permanent: false }]);
    expect(mapResend(json("resend-complained"))).toEqual([{ type: "complaint", email: "complainer@complaint.test" }]);
    expect(mapResend(json("resend-delivered"))).toEqual([]);
  });
  it("accepts a single recipient string and several recipients; null for a non-Resend body", () => {
    expect(mapResend({ type: "email.complained", data: { to: "one@y.test" } })).toEqual([{ type: "complaint", email: "one@y.test" }]);
    expect(mapResend({ type: "email.bounced", data: { to: ["a@y.test", "bad", "b@y.test"], bounce: { type: "Permanent" } } })).toEqual([
      { type: "bounce", email: "a@y.test", permanent: true },
      { type: "bounce", email: "b@y.test", permanent: true },
    ]);
    expect(mapResend({ RecordType: "Bounce" })).toBeNull();
  });
});

describe("adapter registry", () => {
  it("knows postmark and resend only, and not inherited object keys", () => {
    expect(emailWebhookAdapter("postmark")).not.toBeNull();
    expect(emailWebhookAdapter("resend")).not.toBeNull();
    expect(emailWebhookAdapter("ses")).toBeNull();
    expect(emailWebhookAdapter("constructor")).toBeNull();
    expect(emailWebhookAdapter("__proto__")).toBeNull();
  });
});
