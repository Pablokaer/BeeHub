import { beforeEach, describe, expect, it, vi } from "vitest";

// A real SMTP transport (mocked at nodemailer), so the headers handed to it can be inspected.
const sendMail = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("@/server/env", async (orig) => {
  const real = await orig<typeof import("@/server/env")>();
  const settings = { SMTP_URL: "smtp://test.invalid", SUPPORT_EMAIL: "help@beehub.app" };
  return { ...real, env: () => ({ ...real.env(), ...settings }), supportEmail: () => settings.SUPPORT_EMAIL };
});

import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { requestPasswordReset } from "@/server/auth/service";
import { queueNotificationDigests } from "@/server/notification-email";
import { createUnsubscribeToken } from "@/server/mail/unsubscribe-token";
import { unsubscribeWithToken } from "@/server/mail/unsubscribe";
import { GET, POST } from "@/app/api/email/unsubscribe/route";
import { createUser, drainJobs, resetDb, type TestUser } from "../helpers";

type Sent = { to: string; text: string; replyTo?: string; headers?: Record<string, string> };
const sent = () => sendMail.mock.calls.map((c) => c[0] as Sent);

async function optInAndQueue(user: TestUser, types: ("CONNECTION_REQUEST" | "NEW_MESSAGE")[]) {
  for (const type of types) await db.notificationPreference.upsert({ where: { userId_type: { userId: user.id, type } }, create: { userId: user.id, type, email: true }, update: { email: true } });
  await db.notification.createMany({ data: types.map((type, i) => ({ userId: user.id, type, href: "/notifications", text: `Update ${i}`, emailStatus: "QUEUED" as const })) });
}

const oneClick = (url: string) =>
  POST(new NextRequest(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }));
const headerUrl = (mail: Sent) => /^<(.+)>$/.exec(mail.headers!["List-Unsubscribe"]!)![1]!;
const emailPrefs = async (userId: string) =>
  Object.fromEntries((await db.notificationPreference.findMany({ where: { userId } })).map((p) => [p.type, p.email]));

beforeEach(async () => {
  await resetDb();
  sendMail.mockReset();
  sendMail.mockResolvedValue({});
});

describe("one-click unsubscribe (RFC 8058)", () => {
  it("digests carry List-Unsubscribe headers and body links; transactional mail does not", async () => {
    const u = await createUser();
    await optInAndQueue(u, ["CONNECTION_REQUEST", "NEW_MESSAGE"]);
    await queueNotificationDigests();
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await drainJobs();

    const [digest, reset] = [sent().find((m) => m.text.includes("Update 0"))!, sent().find((m) => m.text.includes("reset-password"))!];
    expect(digest.headers).toEqual({
      "List-Unsubscribe": expect.stringMatching(/^<http.+\/api\/email\/unsubscribe\?token=[^>]+>$/),
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(digest.text).toMatch(/Unsubscribe from all notification emails: http\S+\/unsubscribe\?token=/);
    expect(digest.text).toMatch(/Connection requests: http\S+\/unsubscribe\?token=/);
    expect(digest.text).toContain("help@beehub.app");
    expect(reset.headers).toBeUndefined();
    expect(reset.text).not.toContain("unsubscribe");
    for (const m of [digest, reset]) expect(m.replyTo).toBe("help@beehub.app");
  });

  it("the header URL turns every notification email off, without a session, and is idempotent", async () => {
    const u = await createUser();
    await optInAndQueue(u, ["CONNECTION_REQUEST", "NEW_MESSAGE"]);
    await queueNotificationDigests();
    await drainJobs();
    const url = headerUrl(sent()[0]!);

    const first = await oneClick(url);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ unsubscribed: true, scope: "ALL" });
    expect(await emailPrefs(u.id)).toEqual({ CONNECTION_REQUEST: false, NEW_MESSAGE: false });
    expect(await db.auditLog.count({ where: { action: "notifications.email_unsubscribed", entityId: u.id } })).toBe(1);

    const again = await oneClick(url);
    expect(again.status).toBe(200);
    expect(await emailPrefs(u.id)).toEqual({ CONNECTION_REQUEST: false, NEW_MESSAGE: false });
    // Nothing changed the second time, so nothing new is recorded.
    expect(await db.auditLog.count({ where: { action: "notifications.email_unsubscribed", entityId: u.id } })).toBe(1);
  });

  it("a category link turns off only that category and cancels what was waiting for the next digest", async () => {
    const u = await createUser();
    await optInAndQueue(u, ["CONNECTION_REQUEST", "NEW_MESSAGE"]);
    expect(await unsubscribeWithToken(createUnsubscribeToken(u.id, "NEW_MESSAGE"))).toEqual({ ok: true, scope: "NEW_MESSAGE" });
    expect(await emailPrefs(u.id)).toEqual({ CONNECTION_REQUEST: true, NEW_MESSAGE: false });
    const statuses = await db.notification.findMany({ where: { userId: u.id }, select: { type: true, emailStatus: true }, orderBy: { type: "asc" } });
    expect(statuses).toEqual([
      { type: "CONNECTION_REQUEST", emailStatus: "QUEUED" },
      { type: "NEW_MESSAGE", emailStatus: "CANCELLED" },
    ]);
    await queueNotificationDigests();
    await drainJobs();
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.text).toContain("Update 0");
    expect(sent()[0]!.text).not.toContain("Update 1");
  });

  it("a token for user A cannot change user B", async () => {
    const [a, b] = [await createUser(), await createUser()];
    await optInAndQueue(a, ["NEW_MESSAGE"]);
    await optInAndQueue(b, ["NEW_MESSAGE"]);
    const tokenA = createUnsubscribeToken(a.id, "ALL");
    const forged = tokenA.replace(a.id, b.id);
    const res = await oneClick(`http://localhost/api/email/unsubscribe?token=${encodeURIComponent(forged)}`);
    expect(res.status).toBe(400);
    expect(await emailPrefs(b.id)).toEqual({ NEW_MESSAGE: true });
    expect(await emailPrefs(a.id)).toEqual({ NEW_MESSAGE: true });

    expect((await oneClick(`http://localhost/api/email/unsubscribe?token=${encodeURIComponent(tokenA)}`)).status).toBe(200);
    expect(await emailPrefs(a.id)).toEqual({ NEW_MESSAGE: false });
    expect(await emailPrefs(b.id)).toEqual({ NEW_MESSAGE: true });
  });

  it("refuses missing and invalid tokens, and tokens of deleted accounts", async () => {
    expect((await oneClick("http://localhost/api/email/unsubscribe")).status).toBe(400);
    expect((await oneClick("http://localhost/api/email/unsubscribe?token=nope")).status).toBe(400);
    const u = await createUser();
    await db.user.update({ where: { id: u.id }, data: { status: "DELETED" } });
    expect(await unsubscribeWithToken(createUnsubscribeToken(u.id, "ALL"))).toEqual({ ok: false });
  });

  it("GET changes nothing and sends the browser to the confirmation page", async () => {
    const u = await createUser();
    await optInAndQueue(u, ["NEW_MESSAGE"]);
    const token = createUnsubscribeToken(u.id, "ALL");
    const res = await GET(new NextRequest(`http://localhost/api/email/unsubscribe?token=${encodeURIComponent(token)}`));
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/unsubscribe");
    expect(new URL(res.headers.get("location")!).searchParams.get("token")).toBe(token);
    expect(await emailPrefs(u.id)).toEqual({ NEW_MESSAGE: true });
  });
});
