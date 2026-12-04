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
import { requestPasswordReset } from "@/server/auth/service";
import { suppressAddress } from "@/server/mail/suppression";
import { POST } from "@/app/api/webhooks/email-events/route";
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
