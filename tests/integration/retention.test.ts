import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { SCHEDULE } from "@/server/jobs/schedule";
import { purgeAuditLog, purgeEmailOutbox, purgeExpiredInvitations, purgeReadNotifications } from "@/server/retention";
import { createUser, resetDb } from "../helpers";

const DAY = 86_400_000;
const now = new Date();
const ago = (days: number) => new Date(now.getTime() - days * DAY);
const ids = async (rows: Promise<{ id: string }[]>) => (await rows).map((r) => r.id).sort();

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

describe("purgeEmailOutbox", () => {
  it("deletes finished emails past retention and never a QUEUED one with a live job", async () => {
    const mail = (id: string, status: "QUEUED" | "SENT" | "FAILED" | "LOGGED" | "SUPPRESSED" | "CANCELLED", days: number) => ({ id, to: "a@example.test", subject: "s", text: "t", kind: "password-changed", status, createdAt: ago(days) });
    await db.emailOutbox.createMany({
      data: [
        mail("old-sent", "SENT", 31),
        mail("old-failed", "FAILED", 40),
        mail("old-logged", "LOGGED", 31),
        mail("old-suppressed", "SUPPRESSED", 31),
        mail("old-cancelled", "CANCELLED", 31),
        mail("recent-sent", "SENT", 29),
        mail("old-queued-pending", "QUEUED", 60),
        mail("old-queued-running", "QUEUED", 60),
        mail("old-queued-retrying", "QUEUED", 60),
        mail("old-queued-dead", "QUEUED", 60),
        mail("old-queued-nojob", "QUEUED", 60),
        mail("recent-queued-nojob", "QUEUED", 1),
      ],
    });
    const job = (outboxId: string, status: "PENDING" | "RUNNING" | "FAILED" | "DEAD") => ({ type: "send-email", payload: { outboxId }, status, dedupeKey: `send-email:${outboxId}` });
    await db.job.createMany({
      data: [job("old-queued-pending", "PENDING"), job("old-queued-running", "RUNNING"), job("old-queued-retrying", "FAILED"), job("old-queued-dead", "DEAD")],
    });

    const info = vi.spyOn(logger, "info");
    expect(await purgeEmailOutbox({ now, batchSize: 2 })).toEqual({ deleted: 7, releasedNotifications: 0 });
    expect(info).toHaveBeenCalledWith("retention.purged", { table: "EmailOutbox", days: 30, deleted: 7, releasedNotifications: 0 });
    expect(await ids(db.emailOutbox.findMany({ select: { id: true } }))).toEqual(
      ["old-queued-pending", "old-queued-retrying", "old-queued-running", "recent-queued-nojob", "recent-sent"].sort(),
    );
    expect(await purgeEmailOutbox({ now })).toEqual({ deleted: 0, releasedNotifications: 0 });
  });

  it("releases the QUEUED notifications of a purged digest that never finished, for the next digest run", async () => {
    const user = await createUser();
    const digest = (id: string, status: "QUEUED" | "SENT") => ({ id, to: user.email, subject: "s", text: "t", kind: "notification-digest", userId: user.id, status, createdAt: ago(60) });
    await db.emailOutbox.createMany({ data: [digest("stuck-digest", "QUEUED"), digest("live-digest", "QUEUED"), digest("sent-digest", "SENT")] });
    await db.job.create({ data: { type: "send-email", payload: { outboxId: "live-digest" }, status: "PENDING", dedupeKey: "send-email:live-digest" } });
    const n = (id: string, emailOutboxId: string, emailStatus: "QUEUED" | "SENT") => ({ id, userId: user.id, type: "NEW_FOLLOWER" as const, href: "/", text: id, emailOutboxId, emailStatus });
    await db.notification.createMany({
      data: [n("stuck-1", "stuck-digest", "QUEUED"), n("stuck-2", "stuck-digest", "QUEUED"), n("live-1", "live-digest", "QUEUED"), n("sent-1", "sent-digest", "SENT")],
    });

    expect(await purgeEmailOutbox({ now })).toEqual({ deleted: 2, releasedNotifications: 2 });
    expect(await ids(db.emailOutbox.findMany({ select: { id: true } }))).toEqual(["live-digest"]);
    const rows = await db.notification.findMany({ select: { id: true, emailOutboxId: true, emailStatus: true }, orderBy: { id: "asc" } });
    expect(rows).toEqual([
      { id: "live-1", emailOutboxId: "live-digest", emailStatus: "QUEUED" },
      { id: "sent-1", emailOutboxId: "sent-digest", emailStatus: "SENT" },
      { id: "stuck-1", emailOutboxId: null, emailStatus: "QUEUED" },
      { id: "stuck-2", emailOutboxId: null, emailStatus: "QUEUED" },
    ]);
  });
});

describe("purgeReadNotifications", () => {
  it("deletes notifications read more than 180 days ago and keeps unread ones and pending digests", async () => {
    const user = await createUser();
    const n = (id: string, readDaysAgo: number | null, extra: { emailStatus?: "QUEUED" | "SENT"; createdDaysAgo?: number } = {}) => ({
      id,
      userId: user.id,
      type: "NEW_FOLLOWER" as const,
      href: "/",
      text: id,
      readAt: readDaysAgo === null ? null : ago(readDaysAgo),
      ...(extra.emailStatus === undefined ? {} : { emailStatus: extra.emailStatus }),
      createdAt: ago(extra.createdDaysAgo ?? 400),
    });
    await db.notification.createMany({
      data: [
        n("read-old-1", 181),
        n("read-old-2", 300),
        n("read-old-sent", 200, { emailStatus: "SENT" }),
        n("read-old-queued", 200, { emailStatus: "QUEUED" }),
        n("read-recent", 179),
        n("unread-ancient", null),
      ],
    });

    expect(await purgeReadNotifications({ now, batchSize: 2 })).toEqual({ deleted: 3 });
    expect(await ids(db.notification.findMany({ select: { id: true } }))).toEqual(["read-old-queued", "read-recent", "unread-ancient"]);
    expect(await purgeReadNotifications({ now })).toEqual({ deleted: 0 });
  });
});

describe("purgeAuditLog", () => {
  async function seed() {
    await db.auditLog.createMany({
      data: [
        { id: "a-old", action: "auth.login", entityType: "user", createdAt: ago(400) },
        { id: "a-older", action: "auth.login", entityType: "user", createdAt: ago(800) },
        { id: "a-recent", action: "auth.login", entityType: "user", createdAt: ago(10) },
      ],
    });
  }

  it("deletes entries older than the configured retention (365 days by default)", async () => {
    await seed();
    expect(await purgeAuditLog({ now, batchSize: 1 })).toEqual({ deleted: 2 });
    expect(await ids(db.auditLog.findMany({ select: { id: true } }))).toEqual(["a-recent"]);
    expect(await purgeAuditLog({ now })).toEqual({ deleted: 0 });
  });

  it("honours a custom policy and keeps everything when retention is 0", async () => {
    await seed();
    expect(await purgeAuditLog({ now, days: 0 })).toEqual({ deleted: 0 });
    expect(await db.auditLog.count()).toBe(3);
    expect(await purgeAuditLog({ now, days: 500 })).toEqual({ deleted: 1 });
    expect(await ids(db.auditLog.findMany({ select: { id: true } }))).toEqual(["a-old", "a-recent"]);
  });

  it("refuses a retention below the 6-month legal floor for access logs", async () => {
    await seed();
    await expect(purgeAuditLog({ now, days: 182 })).rejects.toThrow(/at least 183 days/);
    expect(await db.auditLog.count()).toBe(3);
  });
});

describe("purgeExpiredInvitations", () => {
  it("deletes pending invitations expired more than 30 days ago and keeps answered ones", async () => {
    const [inviter, invitee] = await Promise.all([createUser(), createUser()]);
    const org = await db.organization.create({ data: { name: "Purge Co", slug: "purge-co", type: "COMPANY", createdById: inviter.id } });
    const inv = (id: string, status: "PENDING" | "ACCEPTED" | "DECLINED" | "CANCELED", expiredDaysAgo: number) => ({
      id, type: "ORG_MEMBER" as const, organizationId: org.id, inviteeId: invitee.id, inviterId: inviter.id, status, createdAt: ago(expiredDaysAgo + 14), expiresAt: ago(expiredDaysAgo),
    });
    // One PENDING invitation per person and team (partial unique index): the pending ones go to separate invitees.
    const [b, c] = await Promise.all([createUser(), createUser()]);
    await db.invitation.createMany({
      data: [
        inv("old-pending", "PENDING", 31),
        { ...inv("recent-expired", "PENDING", 29), inviteeId: b.id },
        { ...inv("live", "PENDING", -5), inviteeId: c.id },
        inv("old-accepted", "ACCEPTED", 90),
        inv("old-declined", "DECLINED", 90),
        inv("old-canceled", "CANCELED", 90),
      ],
    });

    const info = vi.spyOn(logger, "info");
    expect(await purgeExpiredInvitations({ now, batchSize: 1 })).toEqual({ deleted: 1 });
    expect(info).toHaveBeenCalledWith("retention.purged", { table: "Invitation", days: 30, deleted: 1 });
    expect(await ids(db.invitation.findMany({ select: { id: true } }))).toEqual(["live", "old-accepted", "old-canceled", "old-declined", "recent-expired"]);
    expect(await purgeExpiredInvitations({ now })).toEqual({ deleted: 0 });
  });

  it("runs as a daily scheduled task", async () => {
    const task = SCHEDULE.find((t) => t.name === "purge-expired-invitations");
    expect(task?.everyMs).toBe(DAY);
    const [inviter, invitee] = await Promise.all([createUser(), createUser()]);
    const org = await db.organization.create({ data: { name: "Task Co", slug: "task-co", type: "COMPANY", createdById: inviter.id } });
    await db.invitation.create({ data: { type: "ORG_MEMBER", organizationId: org.id, inviteeId: invitee.id, inviterId: inviter.id, expiresAt: ago(60) } });
    expect(await task?.run()).toEqual({ deleted: 1 });
    expect(await db.invitation.count()).toBe(0);
  });
});

describe("retention schedule", () => {
  it("runs each purge daily", () => {
    const daily = SCHEDULE.filter((t) => t.everyMs === DAY).map((t) => t.name);
    expect(daily).toEqual(expect.arrayContaining(["purge-email-outbox", "purge-read-notifications", "purge-audit-log"]));
  });
});
