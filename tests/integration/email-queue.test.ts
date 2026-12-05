import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A real SMTP transport (mocked at nodemailer), so delivery can fail and succeed on demand.
const sendMail = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
// .env.test turns MAIL_STORE_BODIES on so tests can read links from the outbox; the tests below turn it off.
const settings = vi.hoisted(() => ({ MAIL_STORE_BODIES: true }));
vi.mock("@/server/env", async (orig) => {
  const real = await orig<typeof import("@/server/env")>();
  return { ...real, env: () => ({ ...real.env(), SMTP_URL: "smtp://test.invalid", ...settings }) };
});

import { db } from "@/server/db";
import { authenticate, changePassword, requestPasswordReset, resetPassword } from "@/server/auth/service";
import { drainJobs as drain, listDeadJobs, reclaimStuckJobs } from "@/server/jobs/runner";
import { OMITTED_BODY } from "@/server/mail/outbox";
import { queueNotificationDigests } from "@/server/notification-email";
import { createUser, drainJobs, resetDb, type TestUser } from "../helpers";

const tokenIn = (text: string) => /token=([A-Za-z0-9_-]+)/.exec(text)?.[1];
const sentTexts = () => sendMail.mock.calls.map((c) => (c[0] as { text: string }).text);
/** Makes jobs waiting for their backoff due now, as if the delay had passed. */
const backoffElapsed = () => db.job.updateMany({ where: { status: "FAILED" }, data: { runAt: new Date() } });
/** A transport error quoting an address, an SMTP URL with credentials and a tokenized link. */
const smtpError = () =>
  Object.assign(new Error("451 mailbox busy for <victim@x.test> via smtp://user:hunter2@smtp.test; see https://app.test/reset-password?token=leaked-token"), {
    code: "EENVELOPE",
    responseCode: 451,
  });
const SECRETS = ["victim@x.test", "hunter2", "leaked-token", "smtp://", "https://"];

async function queueDigest(user: TestUser, count: number) {
  await db.notification.createMany({
    data: Array.from({ length: count }, (_, i) => ({ userId: user.id, type: "CONNECTION_REQUEST" as const, href: "/network/requests", text: `Update ${i}`, emailStatus: "QUEUED" as const })),
  });
}

beforeEach(async () => {
  await resetDb();
  sendMail.mockReset();
  sendMail.mockResolvedValue({});
  settings.MAIL_STORE_BODIES = true;
});

describe("asynchronous email", () => {
  it("auth flows queue their emails instead of sending them in the request", async () => {
    const fresh = await createUser({ verified: false }); // sign-up: verification email
    const u = await createUser();
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await changePassword(u, "correct horse battery", "another good password", null);
    for (let i = 0; i < 6; i++) await authenticate(u.email, "nope-nope-nope", { ip: `198.51.100.${i}` }).catch(() => undefined);
    await vi.waitFor(async () => expect(await db.emailOutbox.count({ where: { kind: "failed-logins" } })).toBe(1));

    expect(sendMail).not.toHaveBeenCalled();
    const rows = await db.emailOutbox.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => [r.to, r.kind, r.status])).toEqual([
      [fresh.email, "verify-email", "QUEUED"],
      [u.email, "password-reset", "CANCELLED"], // superseded by the password change before it was sent
      [u.email, "password-changed", "QUEUED"],
      [u.email, "failed-logins", "QUEUED"],
    ]);
    const jobs = await db.job.findMany({ where: { type: "send-email" } });
    expect(jobs).toHaveLength(4);
    for (const j of jobs) expect(Object.keys(j.payload as object)).toEqual(["outboxId"]);

    await drainJobs();
    expect(sendMail).toHaveBeenCalledTimes(3);
    const after = await db.emailOutbox.findMany({ where: { status: "SENT" } });
    expect(after.map((r) => r.kind).sort()).toEqual(["failed-logins", "password-changed", "verify-email"]);
    for (const r of after) expect(r.sentAt).not.toBeNull();
    // The cancelled reset email never got a token.
    expect(await db.authToken.count({ where: { userId: u.id, type: "PASSWORD_RESET" } })).toBe(0);
  });

  it("retries a transport failure with backoff, then marks the email SENT", async () => {
    const u = await createUser();
    sendMail.mockRejectedValueOnce(smtpError());
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });

    const first = await drainJobs();
    expect(first).toMatchObject({ claimed: 1, failed: 1, done: 0 });
    const job = await db.job.findFirstOrThrow({ where: { type: "send-email" } });
    expect(job).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(job.runAt.getTime()).toBeGreaterThan(Date.now() + 4_000); // backoff: 5-10 s for the first retry
    const queued = await db.emailOutbox.findFirstOrThrow();
    expect(queued).toMatchObject({ status: "QUEUED", sentAt: null });
    expect(queued.error).toContain("code EENVELOPE, reply 451");
    // The token issued for the failed attempt was discarded.
    expect(await db.authToken.count({ where: { userId: u.id } })).toBe(0);

    expect(await drainJobs()).toMatchObject({ claimed: 0 }); // not due yet
    await backoffElapsed();
    expect(await drainJobs()).toMatchObject({ claimed: 1, done: 1 });
    expect(sendMail).toHaveBeenCalledTimes(2);
    const sent = await db.emailOutbox.findFirstOrThrow();
    expect(sent).toMatchObject({ status: "SENT", error: null });
    expect(sent.sentAt).not.toBeNull();

    // The delivered link works.
    const token = tokenIn(sentTexts().at(-1)!)!;
    await expect(resetPassword(token, "a brand new password")).resolves.toMatchObject({ id: u.id });
  });

  it("marks the email FAILED once the job is DEAD", async () => {
    const u = await createUser();
    sendMail.mockRejectedValue(smtpError());
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await db.job.updateMany({ data: { maxAttempts: 3 } });
    for (let i = 0; i < 3; i++) {
      await backoffElapsed();
      await drainJobs();
    }
    expect(await db.job.findFirstOrThrow()).toMatchObject({ status: "DEAD", attempts: 3 });
    const row = await db.emailOutbox.findFirstOrThrow();
    expect(row.status).toBe("FAILED");
    expect(row.text).not.toContain("token=");
    expect(await db.authToken.count({ where: { userId: u.id } })).toBe(0);
    expect(sendMail).toHaveBeenCalledTimes(3);
  });

  it("marks the email FAILED when a job dies with an expired lock", async () => {
    const u = await createUser();
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await db.job.updateMany({ data: { status: "RUNNING", attempts: 5, maxAttempts: 5, lockedAt: new Date(Date.now() - 3_600_000), lockedBy: "crashed" } });
    expect(await reclaimStuckJobs()).toEqual({ reclaimed: 1 });
    expect((await db.job.findFirstOrThrow()).status).toBe("DEAD");
    expect((await db.emailOutbox.findFirstOrThrow()).status).toBe("FAILED");
  });

  it("keeps tokens, addresses and bodies out of job payloads and error text", async () => {
    const u = await createUser();
    sendMail.mockRejectedValue(smtpError());
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await db.job.updateMany({ data: { maxAttempts: 2 } });
    await drainJobs();
    await backoffElapsed();
    sendMail.mockReset();
    sendMail.mockRejectedValueOnce(smtpError());
    await drainJobs();

    const [dead] = await listDeadJobs();
    expect(dead!.lastError).toContain("EmailDeliveryError: SMTP delivery failed (code EENVELOPE, reply 451)");
    const job = await db.job.findFirstOrThrow();
    const outbox = await db.emailOutbox.findFirstOrThrow();
    // The link that was attempted (in memory only) appears nowhere at rest.
    const attempted = tokenIn(sentTexts()[0]!)!;
    for (const stored of [JSON.stringify(job.payload), job.lastError ?? "", outbox.error ?? "", outbox.text]) {
      for (const secret of [...SECRETS, u.email, attempted]) expect(stored).not.toContain(secret);
    }
  });

  it("with MAIL_STORE_BODIES off, a stored reset email contains no token, before or after sending", async () => {
    settings.MAIL_STORE_BODIES = false;
    const u = await createUser();
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    expect((await db.emailOutbox.findFirstOrThrow()).text).not.toContain("token=");
    await drainJobs();
    const row = await db.emailOutbox.findFirstOrThrow();
    expect(row).toMatchObject({ status: "SENT", subject: expect.stringContaining("Reset your"), text: OMITTED_BODY });
    const token = tokenIn(sentTexts()[0]!)!;
    expect(token).toBeTruthy(); // the member still got the link
    expect(JSON.stringify(await db.emailOutbox.findMany())).not.toContain(token);
    await expect(resetPassword(token, "a brand new password")).resolves.toMatchObject({ id: u.id });
  });

  it("with MAIL_STORE_BODIES off, failed and cancelled emails keep no body either", async () => {
    settings.MAIL_STORE_BODIES = false;
    const u = await createUser();
    sendMail.mockRejectedValue(smtpError());
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await db.job.updateMany({ data: { maxAttempts: 1 } });
    await drainJobs();
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await changePassword(u, "correct horse battery", "another good password", null);
    const rows = await db.emailOutbox.findMany({ where: { kind: "password-reset" }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => [r.status, r.text])).toEqual([
      ["FAILED", OMITTED_BODY],
      ["CANCELLED", OMITTED_BODY],
    ]);
  });

  it("the redaction migration strips bodies that hold token links, and only those", async () => {
    const sql = readFileSync(path.join(process.cwd(), "prisma/migrations/20261204000000_redact_outbox_token_links/migration.sql"), "utf8");
    const base = { to: "old@example.test", subject: "s", status: "SENT" as const };
    await db.emailOutbox.createMany({
      data: [
        { ...base, kind: "verify-email", text: "Confirm: http://localhost:3000/verify-email?token=live-verify-token" },
        { ...base, kind: "password-reset", text: "Reset: https://app.test/reset-password?token=live-reset-token\nIt expires in 1 hour." },
        { ...base, kind: "password-changed", text: "Your password was changed." },
      ],
    });
    await db.$executeRawUnsafe(sql);
    await db.$executeRawUnsafe(sql); // idempotent
    const rows = await db.emailOutbox.findMany({ orderBy: { kind: "asc" } });
    expect(rows.map((r) => [r.kind, r.text])).toEqual([
      ["password-changed", "Your password was changed."],
      ["password-reset", "[Email body redacted: it contained a verification or reset link]"],
      ["verify-email", "[Email body redacted: it contained a verification or reset link]"],
    ]);
  });

  it("respects the suppression list: no token, no send", async () => {
    const u = await createUser();
    await db.emailSuppression.create({ data: { address: u.email, reason: "COMPLAINT", source: "test" } });
    await requestPasswordReset(u.email, { ip: "1.2.3.4" });
    await drainJobs();
    expect(sendMail).not.toHaveBeenCalled();
    expect((await db.emailOutbox.findFirstOrThrow()).status).toBe("SUPPRESSED");
    expect(await db.authToken.count({ where: { userId: u.id } })).toBe(0);
  });
});

describe("notification digests", () => {
  it("marks notifications SENT only after the digest is accepted", async () => {
    const b = await createUser();
    await queueDigest(b, 2);
    sendMail.mockRejectedValueOnce(smtpError());
    expect(await queueNotificationDigests()).toEqual({ users: 1, notifications: 2 });
    await drainJobs();
    const claimed = await db.notification.findMany({ where: { userId: b.id } });
    expect(claimed.map((n) => n.emailStatus)).toEqual(["QUEUED", "QUEUED"]);
    expect(claimed.every((n) => n.emailOutboxId)).toBe(true);
    // A digest run meanwhile does not take them again.
    expect(await queueNotificationDigests()).toEqual({ users: 0, notifications: 0 });

    await backoffElapsed();
    await drainJobs();
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect((await db.notification.findMany({ where: { userId: b.id } })).map((n) => n.emailStatus)).toEqual(["SENT", "SENT"]);
    expect(sendMail.mock.calls[1]![0]).toMatchObject({ subject: expect.stringContaining("2 new updates"), text: expect.stringContaining("Update 1") });
  });

  it("marks notifications FAILED when the digest job dies", async () => {
    const b = await createUser();
    await queueDigest(b, 1);
    sendMail.mockRejectedValue(smtpError());
    await queueNotificationDigests();
    await db.job.updateMany({ data: { maxAttempts: 1 } });
    await drainJobs();
    expect((await db.notification.findFirstOrThrow()).emailStatus).toBe("FAILED");
    expect((await db.emailOutbox.findFirstOrThrow()).status).toBe("FAILED");
  });

  it("releases the notifications for the next digest when the address changed before sending", async () => {
    const b = await createUser();
    await queueDigest(b, 2);
    await queueNotificationDigests();
    await db.user.update({ where: { id: b.id }, data: { email: "moved@example.test" } });
    await drainJobs();
    expect(sendMail).not.toHaveBeenCalled();
    expect((await db.emailOutbox.findFirstOrThrow()).status).toBe("CANCELLED");
    const released = await db.notification.findMany({ where: { userId: b.id } });
    expect(released.map((n) => [n.emailStatus, n.emailOutboxId])).toEqual([["QUEUED", null], ["QUEUED", null]]);

    // The next run mails them to the current address.
    expect(await queueNotificationDigests()).toEqual({ users: 1, notifications: 2 });
    await drainJobs();
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]![0]).toMatchObject({ to: "moved@example.test" });
    expect((await db.notification.findMany({ where: { userId: b.id } })).map((n) => n.emailStatus)).toEqual(["SENT", "SENT"]);
  });

  it("concurrent runs send each notification once", async () => {
    const users = [await createUser(), await createUser(), await createUser()];
    for (const u of users) await queueDigest(u, 5);
    const runs = await Promise.all([1, 2, 3, 4].map(() => queueNotificationDigests()));
    expect(runs.reduce((n, r) => n + r.users, 0)).toBe(3);
    expect(runs.reduce((n, r) => n + r.notifications, 0)).toBe(15);
    expect(await db.emailOutbox.count({ where: { kind: "notification-digest" } })).toBe(3);

    // Two workers draining at once.
    await Promise.all([drain({ workerId: "w1", batchSize: 1 }), drain({ workerId: "w2", batchSize: 1 })]);
    expect(sendMail).toHaveBeenCalledTimes(3);
    expect(sendMail.mock.calls.map((c) => (c[0] as { to: string }).to).sort()).toEqual(users.map((u) => u.email).sort());
    expect(await db.notification.count({ where: { emailStatus: "SENT" } })).toBe(15);
    expect(await queueNotificationDigests()).toEqual({ users: 0, notifications: 0 });
  });

  it("walks the queue in batches and still sends each member one digest", async () => {
    const [a, b, c] = [await createUser(), await createUser(), await createUser()];
    const gone = await createUser();
    await db.user.update({ where: { id: gone.id }, data: { status: "SUSPENDED" } });
    // Interleaved in time, so every member's notifications span several batches of 2.
    const start = Date.now() - 60_000;
    const order = [a, b, c, gone, a, b, c, gone, a, b, c];
    await db.notification.createMany({
      data: order.map((u, i) => ({ userId: u.id, type: "CONNECTION_REQUEST" as const, href: "/network/requests", text: `Update ${i}`, emailStatus: "QUEUED" as const, createdAt: new Date(start + i * 1000) })),
    });

    expect(await queueNotificationDigests({ batchSize: 2 })).toEqual({ users: 3, notifications: 9 });
    const digests = await db.emailOutbox.findMany({ where: { kind: "notification-digest" } });
    expect(digests.map((d) => d.userId).sort()).toEqual([a.id, b.id, c.id].sort());
    for (const d of digests) expect(await db.notification.count({ where: { emailOutboxId: d.id } })).toBe(3);
    // The ineligible member's notifications leave the queue without an email.
    expect((await db.notification.findMany({ where: { userId: gone.id } })).map((n) => n.emailStatus)).toEqual([null, null]);
  });

  it("stops after maxBatches and leaves the rest for the next run", async () => {
    const users = [await createUser(), await createUser(), await createUser()];
    const start = Date.now() - 60_000;
    await db.notification.createMany({
      data: users.map((u, i) => ({ userId: u.id, type: "CONNECTION_REQUEST" as const, href: "/network/requests", text: `Update ${i}`, emailStatus: "QUEUED" as const, createdAt: new Date(start + i * 1000) })),
    });
    expect(await queueNotificationDigests({ batchSize: 1, maxBatches: 2 })).toEqual({ users: 2, notifications: 2 });
    const left = await db.notification.findFirstOrThrow({ where: { emailOutboxId: null } });
    expect(left.userId).toBe(users[2]!.id);
    expect(await queueNotificationDigests({ batchSize: 1, maxBatches: 2 })).toEqual({ users: 1, notifications: 1 });
  });

  it("reads the queue through the partial index", async () => {
    const b = await createUser();
    await queueDigest(b, 3);
    await db.$executeRawUnsafe(`ANALYZE "Notification"`);
    const plan = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL enable_seqscan = off`);
      return tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
        `EXPLAIN SELECT id, "userId", "createdAt" FROM "Notification"
         WHERE "emailStatus" = 'QUEUED' AND "emailOutboxId" IS NULL AND ("createdAt", id) > ('2000-01-01', '')
         ORDER BY "createdAt", id LIMIT 500 FOR UPDATE SKIP LOCKED`,
      );
    });
    expect(plan.map((r) => r["QUERY PLAN"]).join("\n")).toContain("Notification_email_queued_idx");
  });
});
