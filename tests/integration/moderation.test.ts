import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { addComment, createPost, getPost } from "@/server/posts";
import { createProject } from "@/server/projects";
import { createOrganization } from "@/server/organizations";
import { createOpportunity } from "@/server/opportunities";
import { blockUser } from "@/server/social/graph";
import { sendMessage, startConversation } from "@/server/messaging";
import {
  backgroundJobsOverview,
  fileReport,
  listAuditLog,
  listReports,
  moderationStats,
  resolveReport,
  setUserSuspended,
} from "@/server/moderation";
import { fileAppeal, fileSuspensionAppeal, isAppealTokenValid, listAppeals, resolveAppeal } from "@/server/appeals";
import { configurableNotificationTypes } from "@/lib/constants";
import type { ReportTarget } from "@/generated/prisma/enums";
import type { Actor } from "@/server/auth/types";
import { readEvidence } from "@/server/moderation-evidence";
import { createUser, drainJobs, resetDb, viewerOf, withRecentTwoFactor, type TestUser } from "../helpers";

const post = (body: string) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [] });

/** One item of every reportable kind, all authored by `author`. */
async function fixtures() {
  const author = await createUser({ username: "author" });
  const p = await createPost(author, post("Questionable post"));
  const c = await addComment(author, { postId: p.id, body: "Questionable comment" });
  const project = await createProject(author, {
    name: "Shady Project", slug: "shady-project", summary: "A project that got reported.", category: "WEB", stage: "IDEA",
    visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [],
  });
  const org = await createOrganization(author, { name: "Shady Org", slug: "shady-org", type: "COMPANY", tagline: "We do things", tags: [] });
  const opp = await createOpportunity(author, {
    owner: `project:${project.id}`, position: "frontend-developer", title: "Frontend developer wanted",
    description: "Help us build the web interface in React and TypeScript.", category: "ENGINEERING",
    collaborationType: "VOLUNTEER", workMode: "REMOTE", compensationType: "NONE", skills: [], topics: [], publish: true,
  });
  return { author, post: p, comment: c, project, org, opp };
}

describe("moderation", () => {
  beforeEach(resetDb);

  it("validates reports: missing targets, self-reports and private messages", async () => {
    const reporter = await createUser({ username: "reporter" });
    const other = await createUser({ username: "other" });
    const author = await createUser({ username: "msg-author" });
    await expect(fileReport(reporter, { targetType: "POST", targetId: "missing", reason: "SPAM" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(fileReport(reporter, { targetType: "USER", targetId: reporter.id, reason: "SPAM" })).rejects.toMatchObject({ code: "VALIDATION" });

    const conv = await startConversation(author, reporter.id);
    const m = await sendMessage(author, conv, "Buy cheap followers!");
    // Only a participant may report a private message.
    await expect(fileReport(other, { targetType: "MESSAGE", targetId: m.id, reason: "SPAM" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A missing message and someone else's conversation answer alike (#137): no existence probe.
    await expect(fileReport(other, { targetType: "MESSAGE", targetId: "missing", reason: "SPAM" })).rejects.toMatchObject({ code: "NOT_FOUND", message: "We couldn't find what you're reporting." });
    await expect(fileReport(other, { targetType: "MESSAGE", targetId: m.id, reason: "SPAM" })).rejects.toMatchObject({ message: "We couldn't find what you're reporting." });
    // The sender can't report their own message.
    await expect(fileReport(author, { targetType: "MESSAGE", targetId: m.id, reason: "SPAM" })).rejects.toMatchObject({ code: "VALIDATION" });
    const r = await fileReport(reporter, { targetType: "MESSAGE", targetId: m.id, reason: "SPAM", details: "Unsolicited ad" });
    expect(r.details).toBe("Unsolicited ad");
    // Like any report, a DM report keeps a staff-only copy (MOD-02), here with both sides of the conversation.
    expect(readEvidence(r.evidence)).toMatchObject({ authorId: author.id, authorUsername: "msg-author", recipientId: reporter.id, recipientUsername: "reporter", body: "Buy cheap followers!", conversationId: conv });

    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const [queued] = await listReports(mod);
    // No page to open for a private message: the preview names both sides and the time it was sent.
    const sent = m.createdAt.toISOString().slice(0, 16).replace("T", " ");
    expect(queued?.target).toMatchObject({ title: `Private message from @msg-author to @reporter, sent ${sent} UTC`, body: "Buy cheap followers!", href: null, status: "PUBLISHED" });
    await resolveReport(mod, r.id, "remove_content");
    expect(await db.message.findUnique({ where: { id: m.id } })).toBeNull();
    const [done] = await listReports(mod, "ACTIONED");
    expect(done?.target.status).toBe("DELETED");
    // The removed message is shown from its evidence, with the same context as before.
    expect(done?.target).toMatchObject({ title: `Private message from @msg-author to @reporter, sent ${sent} UTC`, body: "Buy cheap followers!", fromEvidence: true });
    expect(done?.resolvedBy?.username).toBe(mod.username);
  });

  it("previews every kind of reported item and removes or restores it", async () => {
    const f = await fixtures();
    const reporter = await createUser({ username: "reporter" });
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const targets = [
      { targetType: "USER", targetId: f.author.id },
      { targetType: "POST", targetId: f.post.id },
      { targetType: "COMMENT", targetId: f.comment.id },
      { targetType: "PROJECT", targetId: f.project.id },
      { targetType: "ORGANIZATION", targetId: f.org.id },
      { targetType: "OPPORTUNITY", targetId: f.opp.id },
    ] as const;
    for (const t of targets) await fileReport(reporter, { ...t, reason: "INAPPROPRIATE" });

    await expect(listReports(reporter)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const queue = await listReports(mod);
    const byType = Object.fromEntries(queue.map((r) => [r.targetType, r.target]));
    expect(byType.USER).toMatchObject({ href: "/u/author", status: "ACTIVE" });
    expect(byType.POST).toMatchObject({ title: "Post by @author", body: "Questionable post", status: "PUBLISHED" });
    expect(byType.COMMENT).toMatchObject({ title: "Comment by @author", href: `/posts/${f.post.id}#c-${f.comment.id}` });
    expect(byType.PROJECT).toMatchObject({ title: "Shady Project", href: "/p/shady-project", status: "ACTIVE" });
    expect(byType.ORGANIZATION).toMatchObject({ title: "Shady Org", body: "We do things", href: "/o/shady-org" });
    expect(byType.OPPORTUNITY).toMatchObject({ title: "Frontend developer wanted", status: "OPEN" });
    expect((await moderationStats(mod)).open).toBe(6);

    const reportFor = (type: string) => queue.find((r) => r.targetType === type)!.id;
    for (const type of ["POST", "COMMENT", "PROJECT", "ORGANIZATION", "OPPORTUNITY"]) await resolveReport(mod, reportFor(type), "remove_content", "policy");
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("REMOVED");
    expect((await db.comment.findUniqueOrThrow({ where: { id: f.comment.id } })).status).toBe("REMOVED");
    expect((await db.project.findUniqueOrThrow({ where: { id: f.project.id } })).status).toBe("REMOVED");
    expect((await db.organization.findUniqueOrThrow({ where: { id: f.org.id } })).status).toBe("REMOVED");
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: f.opp.id } })).status).toBe("REMOVED");

    // Members can't report removed content: it looks missing to them (SEC-19).
    for (const t of targets.slice(1)) await expect(fileReport(reporter, { ...t, reason: "OTHER" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Restoring is a decision on the actioned report (MOD-01), not on a new open one.
    for (const type of ["POST", "COMMENT", "PROJECT", "ORGANIZATION", "OPPORTUNITY"]) await resolveReport(mod, reportFor(type), "restore");
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("PUBLISHED");
    expect((await db.project.findUniqueOrThrow({ where: { id: f.project.id } })).status).toBe("ACTIVE");
    expect((await db.organization.findUniqueOrThrow({ where: { id: f.org.id } })).status).toBe("ACTIVE");
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: f.opp.id } })).status).toBe("CLOSED");

    // Suspending the reported user ends their sessions; dismissing leaves content alone.
    await resolveReport(mod, reportFor("USER"), "suspend_user");
    expect((await db.user.findUniqueOrThrow({ where: { id: f.author.id } })).status).toBe("SUSPENDED");
    expect(await db.session.count({ where: { userId: f.author.id } })).toBe(0);
    // The author is suspended now, so members can't see (or report) the post; staff still can (SEC-19).
    await expect(fileReport(reporter, { targetType: "POST", targetId: f.post.id, reason: "SPAM" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Filed by another moderator: staff can't resolve reports they filed (MOD-01).
    const again = await fileReport(await createUser({ role: "MODERATOR" }), { targetType: "POST", targetId: f.post.id, reason: "SPAM" });
    await resolveReport(mod, again.id, "dismiss");
    expect((await db.report.findUniqueOrThrow({ where: { id: again.id } })).status).toBe("DISMISSED");
    await expect(resolveReport(mod, "missing", "dismiss")).rejects.toMatchObject({ code: "NOT_FOUND" });

    const log = await listAuditLog(mod, 500);
    expect(log.some((l) => l.action === "moderation.user_suspended")).toBe(true);
    expect(log.some((l) => l.action === "moderation.restore")).toBe(true);
  });

  it("only lets staff suspend members, and never admins", async () => {
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const admin = withRecentTwoFactor(await createUser({ role: "ADMIN" }));
    const otherMod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const user = await createUser();
    await expect(setUserSuspended(user, mod.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setUserSuspended(mod, admin.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setUserSuspended(mod, otherMod.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setUserSuspended(mod, "missing", true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await setUserSuspended(admin, otherMod.id, true);
    await setUserSuspended(mod, user.id, true);
    await setUserSuspended(mod, user.id, false);
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe("ACTIVE");
    expect((await db.user.findUniqueOrThrow({ where: { id: otherMod.id } })).status).toBe("SUSPENDED");
  });

  it("gives staff an overview of the background job queue", async () => {
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    await expect(backgroundJobsOverview(await createUser())).rejects.toMatchObject({ code: "FORBIDDEN" });
    const overview = await backgroundJobsOverview(mod);
    expect(overview.counts).toHaveProperty("DEAD");
    expect(Array.isArray(overview.dead)).toBe(true);
    expect(overview.scheduled.length).toBeGreaterThan(0);
  });
});

const projectInput = (slug: string) => ({
  name: `Project ${slug}`,
  slug,
  summary: "A project that will be reported.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: ["Python"],
  topics: ["Education"],
});

async function reportedPost(author: TestUser, reporter: TestUser) {
  const p = await createPost(author, post("spammy spam"));
  const r = await fileReport(reporter, { targetType: "POST", targetId: p.id, reason: "SPAM" });
  return { p, r };
}

async function reportedUser(target: TestUser, reporter: TestUser) {
  return fileReport(reporter, { targetType: "USER", targetId: target.id, reason: "HARASSMENT" });
}

/** The appeal token travels only in the suspension email, rendered by the `send-email` job (bodies are kept outside production). */
async function appealTokenFor(user: TestUser) {
  await drainJobs();
  const mail = await db.emailOutbox.findFirstOrThrow({ where: { to: user.email, kind: "suspension-notice" }, orderBy: { createdAt: "desc" } });
  const m = /\/appeal\?token=([^\s]+)/.exec(mail.text);
  if (!m) throw new Error("no appeal link in the suspension email");
  return decodeURIComponent(m[1]!);
}

describe("MOD-01: moderation actions match the target", () => {
  beforeEach(resetDb);

  it("rejects actions that don't fit the target type", async () => {
    const [author, reporter, mod] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    const { p, r } = await reportedPost(author, reporter);
    await expect(resolveReport(mod, r.id, "suspend_user")).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("PUBLISHED");
    expect((await db.user.findUniqueOrThrow({ where: { id: author.id } })).status).toBe("ACTIVE");
    expect((await db.report.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("OPEN");

    const ur = await reportedUser(author, reporter);
    await expect(resolveReport(mod, ur.id, "remove_content")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("removes only published content and restores only removed content", async () => {
    // `other` is staff: members can't see (or report) removed content (SEC-19).
    const [author, reporter, other, mod] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    const { p, r } = await reportedPost(author, reporter);
    await resolveReport(mod, r.id, "remove_content");
    expect(await getPost(viewerOf(reporter), p.id)).toBeNull();
    await expect(resolveReport(mod, r.id, "remove_content")).rejects.toMatchObject({ code: "CONFLICT" }); // already resolved

    // A second report on already-removed content can't remove it again.
    await db.post.update({ where: { id: p.id }, data: { status: "REMOVED" } });
    const r2 = await fileReport(other, { targetType: "POST", targetId: p.id, reason: "SPAM" });
    await expect(resolveReport(mod, r2.id, "remove_content")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(resolveReport(mod, r2.id, "restore")).rejects.toMatchObject({ code: "CONFLICT" }); // open reports can't restore

    await resolveReport(mod, r.id, "restore");
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("PUBLISHED");
    expect((await db.report.findUniqueOrThrow({ where: { id: r2.id } })).status).toBe("OPEN"); // restoring keeps new reports queued
    await expect(resolveReport(mod, r.id, "restore")).rejects.toMatchObject({ code: "CONFLICT" });

    // Content its author deleted is never resurrected.
    await db.post.update({ where: { id: p.id }, data: { status: "DELETED" } });
    await expect(resolveReport(mod, r.id, "restore")).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("DELETED");
  });

  it("never reactivates an archived project", async () => {
    // The reporter is staff: members can't see (or report) an archived project (SEC-19).
    const [owner, reporter, mod] = await Promise.all([createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    const project = await createProject(owner, projectInput("archived-one"));
    await db.project.update({ where: { id: project.id }, data: { status: "ARCHIVED" } });
    const r = await fileReport(reporter, { targetType: "PROJECT", targetId: project.id, reason: "SPAM" });
    await db.report.update({ where: { id: r.id }, data: { status: "ACTIONED" } });
    await expect(resolveReport(mod, r.id, "restore")).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe("ARCHIVED");
  });
});

describe("MOD-01: suspensions respect rank", () => {
  beforeEach(resetDb);

  it("records who suspended and needs at least that rank to lift", async () => {
    const [member, reporter, mod, admin] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "ADMIN" }).then(withRecentTwoFactor)]);
    const r = await reportedUser(member, reporter);
    await resolveReport(admin, r.id, "suspend_user", "Repeated harassment");
    const suspended = await db.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(suspended).toMatchObject({ status: "SUSPENDED", suspendedById: admin.id, suspendedByRole: "ADMIN" });
    expect(await db.session.count({ where: { userId: member.id } })).toBe(0);

    await expect(resolveReport(mod, r.id, "restore")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setUserSuspended(mod, member.id, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await db.user.findUniqueOrThrow({ where: { id: member.id } })).status).toBe("SUSPENDED");

    await resolveReport(admin, r.id, "restore");
    expect(await db.user.findUniqueOrThrow({ where: { id: member.id } })).toMatchObject({ status: "ACTIVE", suspendedById: null, suspendedByRole: null });
  });

  it("lets a moderator lift a moderator's suspension, and treats unrecorded suspensions as an admin's", async () => {
    const [member, legacy, mod1, mod2] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    await setUserSuspended(mod1, member.id, true);
    await setUserSuspended(mod2, member.id, false);
    expect((await db.user.findUniqueOrThrow({ where: { id: member.id } })).status).toBe("ACTIVE");

    await db.user.update({ where: { id: legacy.id }, data: { status: "SUSPENDED" } });
    await expect(setUserSuspended(mod1, legacy.id, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("only suspends active accounts and never reactivates a self-deactivated one", async () => {
    const [member, mod] = await Promise.all([createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    await db.user.update({ where: { id: member.id }, data: { status: "DEACTIVATED" } });
    await expect(setUserSuspended(mod, member.id, false)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(setUserSuspended(mod, member.id, true)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db.user.findUniqueOrThrow({ where: { id: member.id } })).status).toBe("DEACTIVATED");

    await db.user.update({ where: { id: member.id }, data: { status: "ACTIVE" } });
    await setUserSuspended(mod, member.id, true);
    await expect(setUserSuspended(mod, member.id, true)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("keeps staff rank rules for suspending", async () => {
    const [mod1, mod2, admin] = await Promise.all([createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "ADMIN" }).then(withRecentTwoFactor)]);
    await expect(setUserSuspended(mod1, mod2.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setUserSuspended(mod1, admin.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setUserSuspended(admin, admin.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setUserSuspended(admin, mod1.id, true);
    await expect(setUserSuspended(mod2, mod1.id, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("MOD-01: moderators can't decide about themselves", () => {
  beforeEach(resetDb);

  it("blocks reports about the moderator, their content or filed by them", async () => {
    const [member, mod, mod2] = await Promise.all([createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    const aboutMod = await reportedUser(mod, member);
    await expect(resolveReport(mod, aboutMod.id, "dismiss")).rejects.toMatchObject({ code: "FORBIDDEN" });

    const { r: onModPost } = await reportedPost(mod, member);
    await expect(resolveReport(mod, onModPost.id, "dismiss")).rejects.toMatchObject({ code: "FORBIDDEN" });

    const { r: filedByMod } = await reportedPost(member, mod);
    await expect(resolveReport(mod, filedByMod.id, "remove_content")).rejects.toMatchObject({ code: "FORBIDDEN" });

    const project = await createProject(member, projectInput("shared-team"));
    await db.projectMember.create({ data: { projectId: project.id, userId: mod.id } });
    const onProject = await fileReport(mod2, { targetType: "PROJECT", targetId: project.id, reason: "SPAM" });
    await expect(resolveReport(mod, onProject.id, "remove_content")).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Another moderator handles them.
    await resolveReport(mod2, aboutMod.id, "dismiss");
    await resolveReport(mod2, filedByMod.id, "remove_content");
    expect((await db.report.findUniqueOrThrow({ where: { id: filedByMod.id } })).status).toBe("ACTIONED");
  });
});

describe("MOD-01: notices and appeals", () => {
  beforeEach(resetDb);

  it("tells the author why their content was removed, with an appeal link they can't switch off", async () => {
    const [author, reporter, mod] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    await db.notificationPreference.create({ data: { userId: author.id, type: "MODERATION_NOTICE", inApp: false, email: false } });
    const { p, r } = await reportedPost(author, reporter);
    await resolveReport(mod, r.id, "remove_content");
    const notice = await db.notification.findFirstOrThrow({ where: { userId: author.id, type: "MODERATION_NOTICE" } });
    expect(notice.text).toContain("Reason: Spam");
    expect(notice.href).toBe(`/appeal?type=POST&id=${p.id}`);
    expect(notice.actorId).toBeNull();
    expect(configurableNotificationTypes).not.toContain("MODERATION_NOTICE");
  });

  it("emails a suspended member an appeal link that works once", async () => {
    const [member, reporter, mod, mod2] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    const r = await reportedUser(member, reporter);
    await resolveReport(mod, r.id, "suspend_user");
    const token = await appealTokenFor(member);
    expect(await isAppealTokenValid(token)).toBe(true);
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { to: member.email, kind: "suspension-notice" } });
    expect(mail.text).toContain("Reason: Harassment or bullying");

    const appeal = await fileSuspensionAppeal(token, "I was defending myself, please look again.");
    expect(appeal).toMatchObject({ userId: member.id, targetType: "USER", targetId: member.id, reportId: r.id, status: "OPEN" });
    await expect(fileSuspensionAppeal(token, "Sending this a second time.")).rejects.toMatchObject({ code: "NOT_FOUND" });

    // The moderator who suspended can't review the appeal; another one can.
    await expect(resolveAppeal(mod, appeal.id, "overturn")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await listAppeals(mod2)).map((a) => a.id)).toEqual([appeal.id]);
    await resolveAppeal(mod2, appeal.id, "overturn", "Context shows self-defence");
    expect((await db.user.findUniqueOrThrow({ where: { id: member.id } })).status).toBe("ACTIVE");
    expect((await db.appeal.findUniqueOrThrow({ where: { id: appeal.id } })).status).toBe("OVERTURNED");
    expect(await db.notification.count({ where: { userId: member.id, type: "MODERATION_NOTICE" } })).toBe(1);
    await expect(resolveAppeal(mod2, appeal.id, "uphold")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("lets authors appeal removed content and another moderator decide", async () => {
    const [author, reporter, stranger, mod, mod2] = await Promise.all([
      createUser(), createUser(), createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor),
    ]);
    const { p, r } = await reportedPost(author, reporter);
    const appealInput = { targetType: "POST" as const, targetId: p.id, message: "This was an announcement, not spam." };
    await expect(fileAppeal(author, appealInput)).rejects.toMatchObject({ code: "NOT_FOUND" }); // nothing removed yet

    await resolveReport(mod, r.id, "remove_content", "Looks like spam");
    await expect(fileAppeal(stranger, appealInput)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const appeal = await fileAppeal(author, appealInput);
    await expect(fileAppeal(author, appealInput)).rejects.toMatchObject({ code: "CONFLICT" });

    await expect(resolveAppeal(author, appeal.id, "overturn")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(resolveAppeal(mod, appeal.id, "overturn")).rejects.toMatchObject({ code: "FORBIDDEN" }); // made the decision
    const [listed] = await listAppeals(mod2);
    expect(listed?.decisionReason).toBe("Looks like spam");

    await resolveAppeal(mod2, appeal.id, "uphold", "It is promotional spam.");
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("REMOVED");
    const last = await db.notification.findFirstOrThrow({ where: { userId: author.id, type: "MODERATION_NOTICE" }, orderBy: { createdAt: "desc" } });
    expect(last.text).toContain("stays removed");
    // One appeal per decision: once reviewed, it can't be appealed again.
    await expect(fileAppeal(author, { ...appealInput, message: "Here is more context about the event." })).rejects.toMatchObject({ code: "CONFLICT" });
    const removal = await db.notification.findFirstOrThrow({ where: { userId: author.id, type: "MODERATION_NOTICE", text: { contains: "Reason:" } } });
    expect(removal.text).toContain("Reason: Looks like spam. Open");
  });

  it("overturns on appeal, and keeps the reporting moderator out of the review", async () => {
    const [author, modReporter, mod, mod2] = await Promise.all([
      createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor),
    ]);
    const { p, r } = await reportedPost(author, modReporter);
    await resolveReport(mod, r.id, "remove_content", "Spam.");
    const appeal = await fileAppeal(author, { targetType: "POST", targetId: p.id, message: "Here is more context about the event." });
    await expect(resolveAppeal(modReporter, appeal.id, "overturn")).rejects.toMatchObject({ code: "FORBIDDEN" });

    await resolveAppeal(mod2, appeal.id, "overturn");
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("PUBLISHED");
    expect(await db.notification.count({ where: { userId: author.id, type: "MODERATION_NOTICE", text: { contains: "restored" } } })).toBe(1);
    expect(await db.notification.count({ where: { userId: author.id, text: { contains: "Reason: Spam. Open" } } })).toBe(1); // no double period
  });

  it("settles open appeals when the content is restored from the report", async () => {
    const [author, reporter, mod, mod2] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor), createUser({ role: "MODERATOR" }).then(withRecentTwoFactor)]);
    const { p, r } = await reportedPost(author, reporter);
    await resolveReport(mod, r.id, "remove_content");
    const appeal = await fileAppeal(author, { targetType: "POST", targetId: p.id, message: "Please take another look." });
    await resolveReport(mod2, r.id, "restore");
    expect((await db.appeal.findUniqueOrThrow({ where: { id: appeal.id } })).status).toBe("OVERTURNED");
    await expect(resolveAppeal(mod2, appeal.id, "uphold")).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

const oppInput = (owner: string, extra: Record<string, unknown> = {}) => ({
  owner,
  position: "frontend-developer",
  title: "Frontend developer for our study assistant",
  description: "Help us build the web interface in React and TypeScript. Beginners welcome.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: ["React"],
  topics: ["Education"],
  publish: true,
  ...extra,
});

const report = (actor: Actor, targetType: ReportTarget, targetId: string) => fileReport(actor, { targetType, targetId, reason: "SPAM" });

/** The rejection for a hidden target must be indistinguishable from one for a missing id. */
async function expectLooksMissing(actor: Actor, type: ReportTarget, id: string) {
  const hidden = await report(actor, type, id).catch((e: Error & { code?: string }) => e);
  const missing = await report(actor, type, "does-not-exist").catch((e: Error & { code?: string }) => e);
  expect(hidden).toBeInstanceOf(Error);
  expect(hidden).toMatchObject({ code: "NOT_FOUND", message: (missing as Error).message });
  expect((hidden as Error).constructor).toBe((missing as Error).constructor);
}

describe("SEC-19: reports don't confirm hidden entities", () => {
  beforeEach(resetDb);

  it("treats a private project and its content like ids that don't exist", async () => {
    const owner = await createUser();
    const outsider = await createUser();
    const mod = await createUser({ role: "MODERATOR" });
    const p = await createProject(owner, projectInput("secret-lab"));
    const post = await createPost(owner, { actingAs: `project:${p.id}`, type: "TEXT" as const, body: "Project news", imageKeys: [] });
    const comment = await addComment(owner, { postId: post.id, body: "First!" });
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`));
    await db.project.update({ where: { id: p.id }, data: { visibility: "PRIVATE" } });

    await expectLooksMissing(outsider, "PROJECT", p.id);
    await expectLooksMissing(outsider, "POST", post.id);
    await expectLooksMissing(outsider, "COMMENT", comment.id);
    await expectLooksMissing(outsider, "OPPORTUNITY", opp.id);
    expect(await db.report.count()).toBe(0);

    // Those who can see it can still report it.
    await expect(report(owner, "PROJECT", p.id)).resolves.toMatchObject({ targetId: p.id });
    await expect(report(mod, "POST", post.id)).resolves.toMatchObject({ targetId: post.id });
  });

  it("hides removed posts, draft opportunities and inactive users", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const suspended = await createUser();
    const post = await createPost(author, { actingAs: "user", type: "TEXT" as const, body: "spammy", imageKeys: [] });
    await db.post.update({ where: { id: post.id }, data: { status: "REMOVED" } });
    const draft = await createOpportunity(author, oppInput("user", { publish: false }));
    await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });

    await expectLooksMissing(reporter, "POST", post.id);
    await expectLooksMissing(reporter, "OPPORTUNITY", draft.id);
    await expectLooksMissing(reporter, "USER", suspended.id);
    expect(await db.report.count()).toBe(0);
  });

  it("still lets a member block someone and then report them", async () => {
    const harasser = await createUser();
    const victim = await createUser();
    const post = await createPost(harasser, { actingAs: "user", type: "TEXT" as const, body: "rude", imageKeys: [] });
    await blockUser(victim, harasser.id);
    await expect(report(victim, "USER", harasser.id)).resolves.toMatchObject({ targetId: harasser.id });
    await expect(report(victim, "POST", post.id)).resolves.toMatchObject({ targetId: post.id });
  });
});
