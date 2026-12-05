import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { addComment, createPost } from "@/server/posts";
import { createProject } from "@/server/projects";
import { createOrganization } from "@/server/organizations";
import { createOpportunity } from "@/server/opportunities";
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
import { createUser, resetDb, withRecentTwoFactor } from "../helpers";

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
    const r = await fileReport(reporter, { targetType: "MESSAGE", targetId: m.id, reason: "SPAM", details: "Unsolicited ad" });
    expect(r.details).toBe("Unsolicited ad");

    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const [queued] = await listReports(mod);
    expect(queued.target).toMatchObject({ title: "Message from @msg-author", body: "Buy cheap followers!", href: null, status: "PUBLISHED" });
    await resolveReport(mod, r.id, "remove_content");
    expect(await db.message.findUnique({ where: { id: m.id } })).toBeNull();
    const [done] = await listReports(mod, "ACTIONED");
    expect(done.target.status).toBe("DELETED");
    expect(done.resolvedBy?.username).toBe(mod.username);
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

    // A new report on removed content can be resolved by restoring it.
    for (const t of targets.slice(1)) {
      const r = await fileReport(reporter, { ...t, reason: "OTHER" });
      await resolveReport(mod, r.id, "restore");
    }
    expect((await db.post.findUniqueOrThrow({ where: { id: f.post.id } })).status).toBe("PUBLISHED");
    expect((await db.project.findUniqueOrThrow({ where: { id: f.project.id } })).status).toBe("ACTIVE");
    expect((await db.organization.findUniqueOrThrow({ where: { id: f.org.id } })).status).toBe("ACTIVE");
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: f.opp.id } })).status).toBe("CLOSED");

    // Suspending the reported user ends their sessions; dismissing leaves content alone.
    await resolveReport(mod, reportFor("USER"), "suspend_user");
    expect((await db.user.findUniqueOrThrow({ where: { id: f.author.id } })).status).toBe("SUSPENDED");
    expect(await db.session.count({ where: { userId: f.author.id } })).toBe(0);
    const again = await fileReport(reporter, { targetType: "POST", targetId: f.post.id, reason: "SPAM" });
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
