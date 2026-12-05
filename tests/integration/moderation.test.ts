import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createPost, getPost } from "@/server/posts";
import { createProject } from "@/server/projects";
import { fileReport, resolveReport, setUserSuspended } from "@/server/moderation";
import { fileAppeal, fileSuspensionAppeal, isAppealTokenValid, listAppeals, resolveAppeal } from "@/server/appeals";
import { configurableNotificationTypes } from "@/lib/constants";
import { createUser, resetDb, viewerOf, type TestUser } from "../helpers";

const post = (body: string) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [] });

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

/** The appeal token travels only in the suspension email (bodies are kept outside production). */
async function appealTokenFor(user: TestUser) {
  const mail = await db.emailOutbox.findFirstOrThrow({ where: { to: user.email, kind: "suspension-notice" }, orderBy: { createdAt: "desc" } });
  return /\/appeal\?token=([^\s]+)/.exec(mail.text)![1];
}

describe("MOD-01: moderation actions match the target", () => {
  beforeEach(resetDb);

  it("rejects actions that don't fit the target type", async () => {
    const [author, reporter, mod] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" })]);
    const { p, r } = await reportedPost(author, reporter);
    await expect(resolveReport(mod, r.id, "suspend_user")).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await db.post.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("PUBLISHED");
    expect((await db.user.findUniqueOrThrow({ where: { id: author.id } })).status).toBe("ACTIVE");
    expect((await db.report.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("OPEN");

    const ur = await reportedUser(author, reporter);
    await expect(resolveReport(mod, ur.id, "remove_content")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("removes only published content and restores only removed content", async () => {
    const [author, reporter, other, mod] = await Promise.all([createUser(), createUser(), createUser(), createUser({ role: "MODERATOR" })]);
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
    const [owner, reporter, mod] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" })]);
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
    const [member, reporter, mod, admin] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "ADMIN" })]);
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
    const [member, legacy, mod1, mod2] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" })]);
    await setUserSuspended(mod1, member.id, true);
    await setUserSuspended(mod2, member.id, false);
    expect((await db.user.findUniqueOrThrow({ where: { id: member.id } })).status).toBe("ACTIVE");

    await db.user.update({ where: { id: legacy.id }, data: { status: "SUSPENDED" } });
    await expect(setUserSuspended(mod1, legacy.id, false)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("only suspends active accounts and never reactivates a self-deactivated one", async () => {
    const [member, mod] = await Promise.all([createUser(), createUser({ role: "MODERATOR" })]);
    await db.user.update({ where: { id: member.id }, data: { status: "DEACTIVATED" } });
    await expect(setUserSuspended(mod, member.id, false)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(setUserSuspended(mod, member.id, true)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await db.user.findUniqueOrThrow({ where: { id: member.id } })).status).toBe("DEACTIVATED");

    await db.user.update({ where: { id: member.id }, data: { status: "ACTIVE" } });
    await setUserSuspended(mod, member.id, true);
    await expect(setUserSuspended(mod, member.id, true)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("keeps staff rank rules for suspending", async () => {
    const [mod1, mod2, admin] = await Promise.all([createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" }), createUser({ role: "ADMIN" })]);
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
    const [member, mod, mod2] = await Promise.all([createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" })]);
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
    const [author, reporter, mod] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" })]);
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
    const [member, reporter, mod, mod2] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" })]);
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
      createUser(), createUser(), createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" }),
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
    expect(listed.decisionReason).toBe("Looks like spam");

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
      createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" }),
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
    const [author, reporter, mod, mod2] = await Promise.all([createUser(), createUser(), createUser({ role: "MODERATOR" }), createUser({ role: "MODERATOR" })]);
    const { p, r } = await reportedPost(author, reporter);
    await resolveReport(mod, r.id, "remove_content");
    const appeal = await fileAppeal(author, { targetType: "POST", targetId: p.id, message: "Please take another look." });
    await resolveReport(mod2, r.id, "restore");
    expect((await db.appeal.findUniqueOrThrow({ where: { id: appeal.id } })).status).toBe("OVERTURNED");
    await expect(resolveAppeal(mod2, appeal.id, "uphold")).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
