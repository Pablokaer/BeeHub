import "server-only";
import type { ReportReason, ReportStatus, ReportTarget } from "@/generated/prisma/enums";
import { db } from "./db";
import { audit } from "./audit";
import { ConflictError, ForbiddenError, NotFoundError, StepUpRequiredError, ValidationError } from "./errors";
import { rateLimit } from "./security/rate-limit";
import { hasRecentTwoFactor, isStaff, type Actor } from "./auth/types";
import { lockCredentials } from "./auth/service";
import { jobCountsByStatus, listDeadJobs } from "./jobs/runner";
import { scheduledTasksOverview } from "./jobs/scheduler";
import { getOrgRole, getProjectRole } from "./authz";
import { visiblePostWhere } from "./posts";
import { canManageOpportunity } from "./opportunities";
import { publicOpportunityWhere } from "./opportunity-visibility";

/**
 * Whether the reporter can see the target. A hidden or private item answers exactly like a
 * missing one, so the report endpoint can't be used to probe for ids. Blocks are not applied:
 * blocking someone and then reporting them must keep working. Staff may report removed items so
 * a moderator can file a report and resolve it with "restore".
 */
async function targetExists(actor: Actor, type: ReportTarget, id: string) {
  const staff = isStaff(actor);
  switch (type) {
    case "USER": return !!(await db.user.findFirst({ where: { id, ...(staff ? {} : { status: "ACTIVE" as const }) }, select: { id: true } }));
    case "POST": return !!(await db.post.findFirst({ where: staff ? { id, status: { not: "DELETED" } } : { id, ...visiblePostWhere() }, select: { id: true } }));
    case "COMMENT": return !!(await db.comment.findFirst({
      where: staff ? { id, status: { not: "DELETED" } } : { id, status: "PUBLISHED", author: { status: "ACTIVE" }, post: visiblePostWhere() },
      select: { id: true },
    }));
    case "PROJECT": {
      const p = await db.project.findUnique({ where: { id }, select: { status: true, visibility: true } });
      if (!p) return false;
      if (staff) return true;
      if (p.status === "REMOVED") return false;
      return (p.status === "ACTIVE" && p.visibility === "PUBLIC") || !!(await getProjectRole(actor.id, id));
    }
    case "ORGANIZATION": {
      const o = await db.organization.findUnique({ where: { id }, select: { status: true } });
      if (!o) return false;
      if (staff) return true;
      if (o.status === "REMOVED") return false;
      return o.status === "ACTIVE" || !!(await getOrgRole(actor.id, id));
    }
    case "OPPORTUNITY": {
      const o = await db.opportunity.findUnique({ where: { id }, select: { id: true, status: true, projectId: true, organizationId: true, createdById: true } });
      if (!o) return false;
      if (staff) return true;
      if (o.status === "REMOVED") return false;
      if (await canManageOpportunity(actor, o)) return true;
      // Published (open, closed or filled) and owned by a visible project/org/creator.
      return !!(await db.opportunity.findFirst({ where: { id, status: { not: "DRAFT" }, AND: publicOpportunityWhere().AND }, select: { id: true } }));
    }
    case "MESSAGE": {
      // Only participants may report a private message (which then becomes visible to moderators).
      const m = await db.message.findUnique({ where: { id }, select: { conversation: { select: { participants: { select: { userId: true } } } } } });
      return !!m?.conversation.participants.some((p) => p.userId === actor.id);
    }
  }
}

export async function fileReport(actor: Actor, input: { targetType: ReportTarget; targetId: string; reason: ReportReason; details?: string }) {
  await rateLimit("report", actor.id);
  if (!(await targetExists(actor, input.targetType, input.targetId))) throw new NotFoundError("We couldn't find what you're reporting.");
  if (input.targetType === "USER" && input.targetId === actor.id) throw new ValidationError("You can't report yourself.");
  const open = await db.report.findFirst({ where: { reporterId: actor.id, targetType: input.targetType, targetId: input.targetId, status: "OPEN" } });
  if (open) throw new ConflictError("You've already reported this. Our moderators will review it.");
  const r = await db.report.create({ data: { reporterId: actor.id, ...input, details: input.details ?? null } });
  await audit({ actorId: actor.id, action: "report.filed", entityType: "Report", entityId: r.id, metadata: { targetType: input.targetType, targetId: input.targetId, reason: input.reason } });
  return r;
}

/** Staff only, and only with a second factor entered recently in this session (SEC-09). */
function assertStaff(actor: Actor) {
  if (!isStaff(actor)) throw new ForbiddenError();
  if (!hasRecentTwoFactor(actor)) throw new StepUpRequiredError();
}

/** Loads a short preview of each reported item for the moderation queue. */
async function preview(type: ReportTarget, id: string): Promise<{ title: string; body: string | null; href: string | null; status: string }> {
  switch (type) {
    case "USER": {
      const u = await db.user.findUnique({ where: { id }, select: { username: true, status: true, profile: { select: { displayName: true, headline: true, bio: true } } } });
      return { title: u?.profile?.displayName ?? u?.username ?? "Deleted user", body: u?.profile?.bio ?? u?.profile?.headline ?? null, href: u ? `/u/${u.username}` : null, status: u?.status ?? "DELETED" };
    }
    case "POST": {
      const p = await db.post.findUnique({ where: { id }, select: { body: true, status: true, author: { select: { username: true } } } });
      return { title: `Post by @${p?.author.username ?? "unknown"}`, body: p?.body ?? null, href: `/posts/${id}`, status: p?.status ?? "DELETED" };
    }
    case "COMMENT": {
      const c = await db.comment.findUnique({ where: { id }, select: { body: true, status: true, postId: true, author: { select: { username: true } } } });
      return { title: `Comment by @${c?.author.username ?? "unknown"}`, body: c?.body ?? null, href: c ? `/posts/${c.postId}#c-${id}` : null, status: c?.status ?? "DELETED" };
    }
    case "PROJECT": {
      const p = await db.project.findUnique({ where: { id }, select: { name: true, summary: true, slug: true, status: true } });
      return { title: p?.name ?? "Deleted project", body: p?.summary ?? null, href: p ? `/p/${p.slug}` : null, status: p?.status ?? "DELETED" };
    }
    case "ORGANIZATION": {
      const o = await db.organization.findUnique({ where: { id }, select: { name: true, tagline: true, slug: true, status: true } });
      return { title: o?.name ?? "Deleted organization", body: o?.tagline ?? null, href: o ? `/o/${o.slug}` : null, status: o?.status ?? "DELETED" };
    }
    case "OPPORTUNITY": {
      const o = await db.opportunity.findUnique({ where: { id }, select: { title: true, description: true, status: true } });
      return { title: o?.title ?? "Deleted opportunity", body: o?.description?.slice(0, 400) ?? null, href: `/opportunities/${id}`, status: o?.status ?? "DELETED" };
    }
    case "MESSAGE": {
      const m = await db.message.findUnique({ where: { id }, select: { body: true, sender: { select: { username: true } } } });
      return { title: `Message from @${m?.sender.username ?? "unknown"}`, body: m?.body ?? null, href: null, status: m ? "PUBLISHED" : "DELETED" };
    }
  }
}

export async function listReports(actor: Actor, status: ReportStatus = "OPEN") {
  assertStaff(actor);
  const reports = await db.report.findMany({
    where: { status },
    orderBy: { createdAt: status === "OPEN" ? "asc" : "desc" },
    take: 100,
    include: {
      reporter: { select: { username: true } },
      resolvedBy: { select: { username: true } },
    },
  });
  return Promise.all(reports.map(async (r) => ({ ...r, target: await preview(r.targetType, r.targetId) })));
}

export type ModerationAction = "dismiss" | "remove_content" | "suspend_user" | "restore";

/** Applies a moderation decision; the reported content becomes inaccessible publicly. */
export async function resolveReport(actor: Actor, reportId: string, action: ModerationAction, note?: string) {
  assertStaff(actor);
  const r = await db.report.findUnique({ where: { id: reportId } });
  if (!r) throw new NotFoundError();
  if (action !== "dismiss") await applyAction(actor, r.targetType, r.targetId, action);
  await db.report.updateMany({
    where: { targetType: r.targetType, targetId: r.targetId, status: "OPEN" },
    data: { status: action === "dismiss" ? "DISMISSED" : "ACTIONED", resolvedById: actor.id, resolvedAt: new Date(), resolutionNote: note ?? null },
  });
  await audit({ actorId: actor.id, action: `moderation.${action}`, entityType: r.targetType, entityId: r.targetId, metadata: { reportId, note: note ?? null } });
}

async function applyAction(actor: Actor, type: ReportTarget, id: string, action: ModerationAction) {
  const restore = action === "restore";
  switch (type) {
    case "POST":
      await db.post.updateMany({ where: { id, status: { not: "DELETED" } }, data: { status: restore ? "PUBLISHED" : "REMOVED" } });
      return;
    case "COMMENT":
      await db.comment.updateMany({ where: { id, status: { not: "DELETED" } }, data: { status: restore ? "PUBLISHED" : "REMOVED" } });
      return;
    case "PROJECT":
      await db.project.update({ where: { id }, data: { status: restore ? "ACTIVE" : "REMOVED" } });
      if (!restore) await db.opportunity.updateMany({ where: { projectId: id, status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
      return;
    case "ORGANIZATION":
      await db.organization.update({ where: { id }, data: { status: restore ? "ACTIVE" : "REMOVED" } });
      return;
    case "OPPORTUNITY":
      await db.opportunity.update({ where: { id }, data: { status: restore ? "CLOSED" : "REMOVED" } });
      return;
    case "MESSAGE":
      if (!restore) await db.message.delete({ where: { id } }).catch(() => undefined);
      return;
    case "USER":
      await setUserSuspended(actor, id, !restore);
      return;
  }
}

export async function setUserSuspended(actor: Actor, userId: string, suspended: boolean) {
  assertStaff(actor);
  const target = await db.user.findUnique({ where: { id: userId }, select: { role: true, status: true } });
  if (!target || target.status === "DELETED") throw new NotFoundError();
  if (target.role === "ADMIN" || (target.role === "MODERATOR" && actor.role !== "ADMIN")) throw new ForbiddenError("You can't suspend this account.");
  // Under the account's lock, like sign-in, restore and erasure, so none of them interleaves with this change.
  await db.$transaction(async (tx) => {
    await lockCredentials(tx, userId);
    if (suspended) {
      await tx.user.updateMany({ where: { id: userId, status: { not: "DELETED" } }, data: { status: "SUSPENDED" } });
      await tx.session.deleteMany({ where: { userId } });
      return;
    }
    // An account whose deletion is pending goes back to DEACTIVATED: it stays hidden until it is erased or its owner restores it.
    await tx.user.updateMany({ where: { id: userId, status: { not: "DELETED" }, deletionScheduledFor: null }, data: { status: "ACTIVE" } });
    await tx.user.updateMany({ where: { id: userId, status: { not: "DELETED" }, deletionScheduledFor: { not: null } }, data: { status: "DEACTIVATED" } });
  });
  await audit({ actorId: actor.id, action: suspended ? "moderation.user_suspended" : "moderation.user_restored", entityType: "User", entityId: userId });
}

export async function listAuditLog(actor: Actor, take = 100) {
  assertStaff(actor);
  return db.auditLog.findMany({ orderBy: { createdAt: "desc" }, take, include: { actor: { select: { username: true } } } });
}

export async function moderationStats(actor: Actor) {
  assertStaff(actor);
  const [open, users, posts, projects] = await Promise.all([
    db.report.count({ where: { status: "OPEN" } }),
    db.user.count({ where: { status: "ACTIVE" } }),
    db.post.count({ where: { status: "PUBLISHED" } }),
    db.project.count({ where: { status: "ACTIVE" } }),
  ]);
  return { open, users, posts, projects };
}

/** Background job queue health for staff: counts by status, the scheduled tasks' last runs and the most recent dead jobs. */
export async function backgroundJobsOverview(actor: Actor) {
  assertStaff(actor);
  const [counts, dead, scheduled] = await Promise.all([jobCountsByStatus(), listDeadJobs(10), scheduledTasksOverview()]);
  return { counts, dead, scheduled };
}
