import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
// The test environment has no SMTP; give the mailer a transport so suppression is what stops delivery.
vi.mock("@/server/env", async (orig) => {
  const real = await orig<typeof import("@/server/env")>();
  const { FAKE_SIGNING_SECRET } = await import("../fixtures/email-webhooks/sign");
  return {
    ...real,
    env: () => ({ ...real.env(), SMTP_URL: "smtp://test.invalid", EMAIL_WEBHOOK_SECRET: "hook-secret-value", EMAIL_WEBHOOK_SIGNING_SECRET: FAKE_SIGNING_SECRET }),
  };
});

import { db } from "@/server/db";
import { requestPasswordReset } from "@/server/auth/service";
import { suppressAddress } from "@/server/mail/suppression";
import { POST } from "@/app/api/webhooks/email-events/route";
import { POST as PROVIDER_POST } from "@/app/api/webhooks/email-events/[provider]/route";
import { webhookFixture } from "../fixtures/email-webhooks";
import { signedHeaders } from "../fixtures/email-webhooks/sign";
import { createUser, drainJobs, resetDb } from "../helpers";
const call = (body: unknown, auth?: string) =>
  POST(new NextRequest("http://localhost/api/webhooks/email-events", {
    method: "POST",
    headers: auth ? { authorization: auth, "content-type": "application/json" } : { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
const good = "Bearer hook-secret-value";

beforeEach(async () => { await resetDb(); sendMail.mockClear(); });

describe("mailer suppression", () => {
  it("delivers to addresses that are not suppressed", async () => {
    const u = await createUser({ username: "okuser", verified: false });
    await drainJobs();
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(await db.emailOutbox.findFirstOrThrow({ where: { to: u.email } })).toMatchObject({ kind: "verify-email", status: "SENT" });
  });
  it("skips suppressed recipients (case-insensitive) and records SUPPRESSED, even for security mail", async () => {
    const u = await createUser({ username: "goneuser" });
    await suppressAddress(u.email.toUpperCase(), "BOUNCE", "test");
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await drainJobs();
    expect(sendMail).not.toHaveBeenCalled();
    const row = await db.emailOutbox.findFirstOrThrow({ where: { to: u.email } });
    expect(row.status).toBe("SUPPRESSED");
    expect(row.kind).toBe("password-reset");
    // No reset token was issued for mail that was never sent.
    expect(await db.authToken.count({ where: { userId: u.id } })).toBe(0);
    expect((await db.emailSuppression.findMany()).map((s) => s.address)).toEqual([u.email]);
  });
});

describe("email events webhook", () => {
  const ev = { events: [{ type: "complaint", email: "c@x.test" }] };
  it("returns 401 without a bearer token and 403 with a wrong one", async () => {
    expect((await call(ev)).status).toBe(401);
    expect((await call(ev, "Basic abc")).status).toBe(401);
    expect((await call(ev, "Bearer nope")).status).toBe(403);
    expect((await call(ev, "Bearer hook-secret-value-longer")).status).toBe(403);
    expect(await db.emailSuppression.count()).toBe(0);
  });
  it("rejects malformed payloads", async () => {
    expect((await call({ events: [{ type: "open", email: "a@x.test" }] }, good)).status).toBe(400);
    expect((await call({ events: [{ type: "bounce", email: "nope" }] }, good)).status).toBe(400);
  });
  it("suppresses only permanent bounces and complaints", async () => {
    const res = await call({ events: [
      { type: "bounce", email: "Hard@x.test", permanent: true },
      { type: "bounce", email: "soft@x.test", permanent: false },
      { type: "bounce", email: "unspecified@x.test" },
      { type: "complaint", email: "spam@x.test" },
    ] }, good);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: 4, suppressed: 2 });
    const rows = await db.emailSuppression.findMany({ orderBy: { address: "asc" } });
    expect(rows.map((r) => [r.address, r.reason, r.source])).toEqual([
      ["hard@x.test", "BOUNCE", "webhook"],
      ["spam@x.test", "COMPLAINT", "webhook"],
    ]);
  });
  it("is idempotent", async () => {
    await call(ev, good);
    expect((await call(ev, good)).status).toBe(200);
    expect(await db.emailSuppression.count()).toBe(1);
  });
});

describe("native provider webhooks", () => {
  const native = (provider: string, body: string, headers: Record<string, string> = {}) =>
    PROVIDER_POST(
      new NextRequest(`http://localhost/api/webhooks/email-events/${provider}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }),
      { params: Promise.resolve({ provider }) },
    );
  const pm = { authorization: `Basic ${Buffer.from("beehub:hook-secret-value").toString("base64")}` };
  const addresses = async () => (await db.emailSuppression.findMany({ orderBy: { address: "asc" } })).map((r) => [r.address, r.reason, r.source]);

  it("postmark: suppresses hard bounces and complaints, acknowledges soft bounces and deliveries", async () => {
    const results = [];
    for (const f of ["postmark-hard-bounce", "postmark-soft-bounce", "postmark-spam-complaint", "postmark-delivery"]) {
      const res = await native("postmark", webhookFixture(f), pm);
      expect(res.status, f).toBe(200);
      results.push(await res.json());
    }
    expect(results).toEqual([{ received: 1, suppressed: 1 }, { received: 1, suppressed: 0 }, { received: 1, suppressed: 1 }, { received: 0, suppressed: 0 }]);
    expect(await addresses()).toEqual([["complainer@complaint.test", "COMPLAINT", "webhook"], ["gone.member@bounce.test", "BOUNCE", "webhook"]]);
  });

  it("postmark: 401 without basic auth, 403 with a wrong password, nothing suppressed", async () => {
    const body = webhookFixture("postmark-hard-bounce");
    expect((await native("postmark", body)).status).toBe(401);
    expect((await native("postmark", body, { authorization: "Bearer hook-secret-value" })).status).toBe(401);
    expect((await native("postmark", body, { authorization: `Basic ${Buffer.from("beehub:nope").toString("base64")}` })).status).toBe(403);
    expect(await db.emailSuppression.count()).toBe(0);
  });

  it("resend: suppresses signed permanent bounces and complaints, acknowledges transient bounces and other events", async () => {
    const results = [];
    for (const f of ["resend-bounced-permanent", "resend-bounced-transient", "resend-complained", "resend-delivered"]) {
      const body = webhookFixture(f);
      const res = await native("resend", body, signedHeaders(body));
      expect(res.status, f).toBe(200);
      results.push(await res.json());
    }
    expect(results).toEqual([{ received: 1, suppressed: 1 }, { received: 1, suppressed: 0 }, { received: 1, suppressed: 1 }, { received: 0, suppressed: 0 }]);
    expect(await addresses()).toEqual([["complainer@complaint.test", "COMPLAINT", "webhook"], ["gone.member@bounce.test", "BOUNCE", "webhook"]]);
  });

  it("resend: refuses unsigned, tampered and stale requests before reading the payload", async () => {
    const body = webhookFixture("resend-bounced-permanent");
    expect((await native("resend", body)).status).toBe(401);
    expect((await native("resend", body.replace("Gone.Member", "Someone.Else"), signedHeaders(body))).status).toBe(403);
    expect((await native("resend", body, signedHeaders(body, { timestamp: Math.floor(Date.now() / 1000) - 3600 }))).status).toBe(403);
    expect(await db.emailSuppression.count()).toBe(0);
  });

  it("is idempotent across provider retries", async () => {
    const body = webhookFixture("resend-complained");
    expect((await native("resend", body, signedHeaders(body))).status).toBe(200);
    expect((await native("resend", body, signedHeaders(body))).status).toBe(200);
    expect(await db.emailSuppression.count()).toBe(1);
  });

  it("404 for an unknown provider, 400 for a body that is not JSON or not the provider's shape, 413 when too large", async () => {
    expect((await native("ses", webhookFixture("postmark-hard-bounce"), pm)).status).toBe(404);
    expect((await native("postmark", "not json", pm)).status).toBe(400);
    expect((await native("postmark", JSON.stringify({ events: [] }), pm)).status).toBe(400);
    const huge = JSON.stringify({ RecordType: "Delivery", padding: "x".repeat(300 * 1024) });
    expect((await native("postmark", huge, pm)).status).toBe(413);
    expect(await db.emailSuppression.count()).toBe(0);
  });
});
