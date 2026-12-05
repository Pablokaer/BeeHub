import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { Prisma } from "@/generated/prisma/client";
import { eraseDueAccounts, requestAccountDeletion } from "@/server/auth/service";
import { getConversation, sendMessage, startConversation } from "@/server/messaging";
import { fileReport, listReports, resolveReport } from "@/server/moderation";
import { EVIDENCE_TEXT_MAX, readEvidence } from "@/server/moderation-evidence";
import { purgeReportEvidence, REPORT_EVIDENCE_RETENTION_DAYS, RESOLVED_REPORT_RETENTION_DAYS } from "@/server/retention";
import { SCHEDULE } from "@/server/jobs/schedule";
import { createPost, deletePost } from "@/server/posts";
import { createUser, resetDb, withRecentTwoFactor } from "../helpers";

const DAY = 86_400_000;
const post = (body: string) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [] });

describe("moderation evidence (MOD-02)", () => {
  beforeEach(resetDb);

  it("keeps a removed private message as staff-only evidence on the report", async () => {
    const sender = await createUser();
    const reporter = await createUser();
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const conv = await startConversation(sender, reporter.id);
    const msg = await sendMessage(sender, conv, "Send me your password or else.");

    const r = await fileReport(reporter, { targetType: "MESSAGE", targetId: msg.id, reason: "HARASSMENT" });
    expect(readEvidence(r.evidence)).toMatchObject({
      authorId: sender.id,
      authorUsername: sender.username,
      body: "Send me your password or else.",
      conversationId: conv,
      contentCreatedAt: msg.createdAt.toISOString(),
    });

    await resolveReport(mod, r.id, "remove_content", "threat");
    // Participants no longer see the message...
    expect(await db.message.count({ where: { id: msg.id } })).toBe(0);
    expect((await getConversation(reporter, conv)).messages).toEqual([]);
    expect((await getConversation(sender, conv)).messages).toEqual([]);
    // ...but the decision keeps its evidence, shown to staff in the resolved queue.
    const [resolved] = await listReports(mod, "ACTIONED");
    expect(resolved!.target).toMatchObject({ status: "DELETED", body: "Send me your password or else.", fromEvidence: true });
    expect(resolved!.evidence).toMatchObject({ authorUsername: sender.username });
    await expect(listReports(reporter, "ACTIONED")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("keeps the content as reported after the author deletes it, and clears it when the author's account is erased", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const p = await createPost(author, post("buy cheap followers at spam.example"));
    const r = await fileReport(reporter, { targetType: "POST", targetId: p.id, reason: "SPAM" });
    const profile = await fileReport(reporter, { targetType: "USER", targetId: author.id, reason: "SPAM" });
    await deletePost(author, p.id);
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("DELETED");
    expect(readEvidence((await db.report.findUniqueOrThrow({ where: { id: r.id } })).evidence)?.body).toBe("buy cheap followers at spam.example");
    const open = (await listReports(mod, "OPEN")).find((x) => x.id === r.id);
    expect(open!.target).toMatchObject({ status: "DELETED", body: "buy cheap followers at spam.example", fromEvidence: true });
    expect(open!.evidence).toMatchObject({ authorId: author.id, authorUsername: author.username });

    // Account erasure (PRIV-02) clears evidence copied from the member's content or about their account.
    const { scheduledFor } = await requestAccountDeletion(author, "correct horse battery");
    expect(await eraseDueAccounts(new Date(scheduledFor.getTime() + 1))).toEqual({ erased: 1 });
    const rows = await db.report.findMany({ where: { id: { in: [r.id, profile.id] } }, select: { evidence: true } });
    expect(rows).toEqual([{ evidence: null }, { evidence: null }]);
  });

  it("keeps a reported message's evidence when its recipient is erased, without naming them", async () => {
    const sender = await createUser();
    const reporter = await createUser();
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const conv = await startConversation(sender, reporter.id);
    const msg = await sendMessage(sender, conv, "unsolicited ad");
    const r = await fileReport(reporter, { targetType: "MESSAGE", targetId: msg.id, reason: "SPAM" });
    expect(readEvidence(r.evidence)).toMatchObject({ recipientId: reporter.id, recipientUsername: reporter.username });
    await resolveReport(mod, r.id, "remove_content");

    const { scheduledFor } = await requestAccountDeletion(reporter, "correct horse battery");
    expect(await eraseDueAccounts(new Date(scheduledFor.getTime() + 1))).toEqual({ erased: 1 });
    const kept = readEvidence((await db.report.findUniqueOrThrow({ where: { id: r.id } })).evidence);
    expect(kept).toMatchObject({ authorId: sender.id, body: "unsolicited ad" });
    expect(kept).not.toHaveProperty("recipientId");
    expect(kept).not.toHaveProperty("recipientUsername");
    const [resolved] = await listReports(mod, "ACTIONED");
    expect(resolved!.target.title).toMatch(new RegExp(`^Private message from @${sender.username} to a deleted member, sent `));
  });

  it("shows live content while it exists, and caps long bodies", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const conv = await startConversation(author, reporter.id);
    const msg = await sendMessage(author, conv, "x".repeat(EVIDENCE_TEXT_MAX + 50));
    const r = await fileReport(reporter, { targetType: "MESSAGE", targetId: msg.id, reason: "SPAM" });
    expect(readEvidence(r.evidence)?.body).toHaveLength(EVIDENCE_TEXT_MAX);
    const [open] = await listReports(mod, "OPEN");
    expect(open!.target).toMatchObject({ status: "PUBLISHED", fromEvidence: false });
    expect(open!.target.body).toHaveLength(EVIDENCE_TEXT_MAX + 50);
  });

  it("never splits an emoji at the length cap (jsonb rejects lone surrogates)", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const conv = await startConversation(author, reporter.id);
    // The emoji's two UTF-16 units sit at positions 9,999 and 10,000.
    const msg = await sendMessage(author, conv, "x".repeat(EVIDENCE_TEXT_MAX - 1) + "\u{1F600}tail");
    const r = await fileReport(reporter, { targetType: "MESSAGE", targetId: msg.id, reason: "SPAM" });
    const stored = async () => readEvidence((await db.report.findUniqueOrThrow({ where: { id: r.id } })).evidence)?.body;
    expect(await stored()).toBe("x".repeat(EVIDENCE_TEXT_MAX - 1));

    // The capture before a decision on a legacy report uses the same cut.
    await db.report.update({ where: { id: r.id }, data: { evidence: Prisma.DbNull } });
    await resolveReport(mod, r.id, "remove_content");
    expect(await stored()).toBe("x".repeat(EVIDENCE_TEXT_MAX - 1));
  });

  it("captures evidence at decision time for reports filed without it", async () => {
    const sender = await createUser();
    const reporter = await createUser();
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const conv = await startConversation(sender, reporter.id);
    const msg = await sendMessage(sender, conv, "legacy report target");
    const r = await fileReport(reporter, { targetType: "MESSAGE", targetId: msg.id, reason: "SPAM" });
    // A report filed before evidence was kept.
    await db.report.update({ where: { id: r.id }, data: { evidence: Prisma.DbNull } });

    await resolveReport(mod, r.id, "remove_content");
    expect(readEvidence((await db.report.findUniqueOrThrow({ where: { id: r.id } })).evidence)).toMatchObject({ body: "legacy report target", authorId: sender.id });
  });

  it("clears evidence 180 days after the report is resolved, never on open reports", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const other = await createUser();
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const now = new Date("2026-12-04T00:00:00.000Z");
    const old = await fileReport(reporter, { targetType: "POST", targetId: (await createPost(author, post("old"))).id, reason: "SPAM" });
    const recent = await fileReport(reporter, { targetType: "POST", targetId: (await createPost(author, post("recent"))).id, reason: "SPAM" });
    const open = await fileReport(other, { targetType: "POST", targetId: (await createPost(author, post("open"))).id, reason: "SPAM" });
    await resolveReport(mod, old.id, "remove_content");
    await resolveReport(mod, recent.id, "dismiss");
    await db.report.update({ where: { id: old.id }, data: { resolvedAt: new Date(now.getTime() - (REPORT_EVIDENCE_RETENTION_DAYS + 1) * DAY) } });
    await db.report.update({ where: { id: recent.id }, data: { resolvedAt: new Date(now.getTime() - (REPORT_EVIDENCE_RETENTION_DAYS - 1) * DAY) } });
    await db.report.update({ where: { id: open.id }, data: { createdAt: new Date(now.getTime() - 400 * DAY) } });

    expect(await purgeReportEvidence({ now, batchSize: 1 })).toEqual({ cleared: 1 });
    const rows = await db.report.findMany({ select: { id: true, evidence: true, status: true } });
    const byId = new Map(rows.map((x) => [x.id, x]));
    expect(byId.get(old.id)).toMatchObject({ evidence: null, status: "ACTIONED" });
    expect(readEvidence(byId.get(recent.id)!.evidence)?.body).toBe("recent");
    expect(readEvidence(byId.get(open.id)!.evidence)?.body).toBe("open");
    // Idempotent.
    expect(await purgeReportEvidence({ now })).toEqual({ cleared: 0 });
    expect(SCHEDULE.map((t) => t.name)).toEqual(expect.arrayContaining(["purge-report-evidence", "purge-resolved-reports"]));
    // Evidence never outlives its report.
    expect(REPORT_EVIDENCE_RETENTION_DAYS).toBeLessThan(RESOLVED_REPORT_RETENTION_DAYS);
    await expect(purgeReportEvidence({ now, days: RESOLVED_REPORT_RETENTION_DAYS + 1 })).rejects.toThrow();
  });
});
