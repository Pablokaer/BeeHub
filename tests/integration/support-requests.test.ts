import { beforeEach, describe, expect, it, vi } from "vitest";

// A real SMTP transport (mocked at nodemailer) and configured team addresses, to see where requests go.
const sendMail = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("@/server/env", async (orig) => {
  const real = await orig<typeof import("@/server/env")>();
  return { ...real, env: () => ({ ...real.env(), SMTP_URL: "smtp://test.invalid", SUPPORT_EMAIL: "help@team.test", ABUSE_EMAIL: "abuse@team.test" }) };
});

import { db } from "@/server/db";
import { deliverSupportRequest, listSupportRequests, setSupportRequestHandled, submitSupportRequest, supportReference, type SupportRequestInput } from "@/server/support";
import { purgeHandledSupportRequests } from "@/server/retention";
import { createUser, drainJobs, resetDb, withRecentTwoFactor } from "../helpers";

type Sent = { to: string; subject: string; text: string };
const sent = () => sendMail.mock.calls.map((c) => c[0] as Sent);

const input = (extra: Partial<SupportRequestInput> = {}): SupportRequestInput => ({
  category: "TAKEDOWN",
  name: "Carla Souza",
  email: "carla@example.test",
  subject: "Photo of me posted without consent",
  message: "A post shows a photo of me that I never agreed to share. Please remove it.",
  url: "https://beehub.app/posts/abc",
  ...extra,
});

describe("contact form requests", () => {
  beforeEach(async () => {
    sendMail.mockReset();
    sendMail.mockResolvedValue({});
    await resetDb();
  });

  it("stores the request and forwards it to the team address of its category, once", async () => {
    const { id } = await submitSupportRequest(input(), { ip: "198.51.100.7" });
    const row = await db.supportRequest.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ category: "TAKEDOWN", email: "carla@example.test", url: "https://beehub.app/posts/abc", notifiedAt: null, handledAt: null });
    // Only the id is in the job payload: no address or message.
    const job = await db.job.findFirstOrThrow({ where: { type: "deliver-support-request" } });
    expect(job.payload).toEqual({ requestId: id });

    await drainJobs();
    expect(sent()).toHaveLength(1);
    const [mail] = sent();
    expect(mail!.to).toBe("abuse@team.test"); // takedown notices go to the abuse address
    expect(mail!.subject).toContain(`#${supportReference(id)}`);
    expect(mail!.text).toContain("From: Carla Souza <carla@example.test>");
    expect(mail!.text).toContain("About: https://beehub.app/posts/abc");
    expect((await db.supportRequest.findUniqueOrThrow({ where: { id } })).notifiedAt).not.toBeNull();
    // Nothing goes to the sender: the form must not relay mail to addresses people type.
    expect(sent().some((e) => e.to === "carla@example.test")).toBe(false);
    expect(await db.emailOutbox.count({ where: { to: "carla@example.test" } })).toBe(0);

    await deliverSupportRequest(id);
    expect(sent()).toHaveLength(1);
  });

  it("routes each category to its channel, falling back to SUPPORT_EMAIL", async () => {
    await submitSupportRequest(input({ category: "PRIVACY", url: undefined }), { ip: "198.51.100.30" });
    await submitSupportRequest(input({ category: "ACCOUNT_RECOVERY", email: "locked@example.test", url: undefined }), { ip: "198.51.100.31" });
    await drainJobs();
    expect(sent().map((m) => m.to)).toEqual(["help@team.test", "help@team.test"]);
    expect(sent()[1]!.text).toContain("docs/ops/account-recovery.md");
  });

  it("retries a delivery that failed, and keeps the request either way", async () => {
    sendMail.mockRejectedValueOnce(Object.assign(new Error("451 try later"), { responseCode: 451 }));
    const { id } = await submitSupportRequest(input(), { ip: "198.51.100.32" });
    await drainJobs();
    expect((await db.supportRequest.findUniqueOrThrow({ where: { id } })).notifiedAt).toBeNull();
    await db.job.updateMany({ where: { status: "FAILED" }, data: { runAt: new Date() } });
    await drainJobs();
    expect((await db.supportRequest.findUniqueOrThrow({ where: { id } })).notifiedAt).not.toBeNull();
  });

  it("rate-limits per client address, per sender address, and site-wide without an address", async () => {
    for (let i = 0; i < 5; i++) await submitSupportRequest(input({ email: `p${i}@example.test` }), { ip: "198.51.100.8" });
    await expect(submitSupportRequest(input({ email: "p9@example.test" }), { ip: "198.51.100.8" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    for (let i = 0; i < 5; i++) await submitSupportRequest(input({ email: "same@example.test" }), { ip: `198.51.100.${20 + i}` });
    await expect(submitSupportRequest(input({ email: "same@example.test" }), { ip: "198.51.100.40" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await submitSupportRequest(input({ email: "anon@example.test" }), {});
    expect(await db.rateLimit.count({ where: { key: "contactGlobal:*" } })).toBe(1);
  });

  it("lists open requests for staff with a recent second factor, and marks them handled (audited)", async () => {
    const { id } = await submitSupportRequest(input(), { ip: "198.51.100.9" });
    const moderator = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const member = await createUser();
    await expect(listSupportRequests(member)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(listSupportRequests({ ...moderator, twoFactorVerifiedAt: null })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect((await listSupportRequests(moderator)).map((r) => r.id)).toEqual([id]);

    await expect(setSupportRequestHandled(member, id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setSupportRequestHandled(moderator, id, true);
    expect(await listSupportRequests(moderator)).toHaveLength(0);
    expect((await listSupportRequests(moderator, { handled: true })).map((r) => r.id)).toEqual([id]);
    expect(await db.auditLog.count({ where: { action: "support.request_handled", entityId: id, actorId: moderator.id } })).toBe(1);
    await setSupportRequestHandled(moderator, id, false);
    expect(await listSupportRequests(moderator)).toHaveLength(1);
    await expect(setSupportRequestHandled(moderator, "missing", true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("purges handled requests after a year and keeps open ones", async () => {
    const [{ id: old }, { id: open }, { id: recent }] = [
      await submitSupportRequest(input({ email: "a@example.test" }), { ip: "198.51.100.10" }),
      await submitSupportRequest(input({ email: "b@example.test" }), { ip: "198.51.100.11" }),
      await submitSupportRequest(input({ email: "c@example.test" }), { ip: "198.51.100.12" }),
    ];
    const longAgo = new Date(Date.now() - 400 * 86_400_000);
    await db.supportRequest.update({ where: { id: old }, data: { handledAt: longAgo, createdAt: longAgo } });
    await db.supportRequest.update({ where: { id: open }, data: { createdAt: longAgo } });
    await db.supportRequest.update({ where: { id: recent }, data: { handledAt: new Date() } });
    expect(await purgeHandledSupportRequests()).toEqual({ deleted: 1 });
    expect((await db.supportRequest.findMany({ select: { id: true } })).map((r) => r.id).sort()).toEqual([open, recent].sort());
  });
});
