import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const sendMail = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
// The test environment has no SMTP; give the mailer a transport so suppression is what stops delivery.
vi.mock("@/server/env", async (orig) => {
  const real = await orig<typeof import("@/server/env")>();
  return { ...real, env: () => ({ ...real.env(), SMTP_URL: "smtp://test.invalid", EMAIL_WEBHOOK_SECRET: "hook-secret-value" }) };
});

import { db } from "@/server/db";
import { sendEmail } from "@/server/mail/mailer";
import { suppressAddress } from "@/server/mail/suppression";
import { POST } from "@/app/api/webhooks/email-events/route";
import { resetDb } from "../helpers";

const mail = (to: string) => ({ to, subject: "Hi", text: "body", kind: "verify-email" });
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
    await sendEmail(mail("ok@x.test"));
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect((await db.emailOutbox.findFirstOrThrow()).status).toBe("SENT");
  });
  it("skips suppressed recipients (case-insensitive) and records SUPPRESSED, even for security mail", async () => {
    await suppressAddress("Gone@X.test", "BOUNCE", "test");
    await sendEmail(mail("gone@x.TEST"));
    expect(sendMail).not.toHaveBeenCalled();
    const row = await db.emailOutbox.findFirstOrThrow();
    expect(row.status).toBe("SUPPRESSED");
    expect(row.kind).toBe("verify-email");
    expect((await db.emailSuppression.findMany()).map((s) => s.address)).toEqual(["gone@x.test"]);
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
