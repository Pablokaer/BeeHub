import "server-only";
import type { AppealStatus, ReportTarget } from "@/generated/prisma/enums";
import { reportReasonLabels } from "@/lib/constants";
import { db, type Tx } from "./db";
import { audit } from "./audit";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors";
import { rateLimit } from "./security/rate-limit";
import { sha256 } from "./security/crypto";
import { sendEmail } from "./mail/mailer";
import { suspensionAppealUpheldTemplate } from "./mail/templates";
import { applyAction, assertNotInvolved, moderationNotice, targetInfo } from "./moderation";
import { isStaff, type Actor } from "./auth/types";

/** Content a signed-in member can appeal. Messages are deleted outright; suspended accounts appeal by emailed link. */
const APPEALABLE_CONTENT: readonly ReportTarget[] = ["POST", "COMMENT", "PROJECT", "ORGANIZATION", "OPPORTUNITY"];

const NOTHING_TO_APPEAL = "There's no moderation decision to appeal here.";
const INVALID_LINK = "This appeal link is invalid or has expired.";

/** The removed content the actor may appeal, or null when there's nothing of theirs to appeal. */
export async function getAppealableContent(actor: Actor, type: ReportTarget, id: string) {
  if (!APPEALABLE_CONTENT.includes(type)) return null;
  const info = await targetInfo(type, id);
  if (!info || info.ownerId !== actor.id || info.status !== "REMOVED") return null;
  return info;
}

async function createAppeal(tx: Tx, userId: string, type: ReportTarget, id: string, message: string) {
  // Serialize appeals by the same member so two submissions can't both pass the duplicate check.
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
  const report = await tx.report.findFirst({ where: { targetType: type, targetId: id, status: "ACTIONED" }, orderBy: { resolvedAt: "desc" }, select: { id: true } });
  // One appeal per decision: a suspension is identified by when it started, a removal by its report.
  const suspendedAt = type === "USER" ? (await tx.user.findUnique({ where: { id }, select: { suspendedAt: true } }))?.suspendedAt : null;
  const earlier = await tx.appeal.findFirst({
    where: { userId, targetType: type, targetId: id, ...(type === "USER" ? (suspendedAt ? { createdAt: { gte: suspendedAt } } : {}) : { reportId: report?.id ?? null }) },
    select: { status: true },
  });
  if (earlier?.status === "OPEN") throw new ConflictError("You've already appealed this decision. A moderator will review it.");
  if (earlier) throw new ConflictError("This decision was already reviewed on appeal.");
  return tx.appeal.create({ data: { userId, targetType: type, targetId: id, reportId: report?.id ?? null, message } });
}

/** A signed-in member appeals the removal of their content. */
export async function fileAppeal(actor: Actor, input: { targetType: ReportTarget; targetId: string; message: string }) {
  await rateLimit("appeal", actor.id);
  if (!(await getAppealableContent(actor, input.targetType, input.targetId))) throw new NotFoundError(NOTHING_TO_APPEAL);
  const appeal = await db.$transaction((tx) => createAppeal(tx, actor.id, input.targetType, input.targetId, input.message));
  await audit({ actorId: actor.id, action: "appeal.filed", entityType: input.targetType, entityId: input.targetId, metadata: { appealId: appeal.id } });
  return appeal;
}

async function validAppealToken(token: string) {
  const record = await db.authToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: { select: { status: true } } } });
  if (!record || record.type !== "APPEAL" || record.usedAt || record.expiresAt < new Date() || record.user.status !== "SUSPENDED") return null;
  return record;
}

/** Whether an emailed suspension-appeal link can still be used (for the appeal page). */
export async function isAppealTokenValid(token: string) {
  return !!(await validAppealToken(token));
}

/** A suspended member, who can't sign in, appeals through the link in their suspension notice. Each link works once. */
export async function fileSuspensionAppeal(token: string, message: string) {
  const record = await validAppealToken(token);
  if (!record) throw new NotFoundError(INVALID_LINK);
  await rateLimit("appeal", record.userId);
  const appeal = await db.$transaction(async (tx) => {
    const consumed = await tx.authToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() }, user: { status: "SUSPENDED" } },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) throw new NotFoundError(INVALID_LINK);
    return createAppeal(tx, record.userId, "USER", record.userId, message);
  });
  await audit({ actorId: record.userId, action: "appeal.filed", entityType: "USER", entityId: record.userId, metadata: { appealId: appeal.id } });
  return appeal;
}

export async function listAppeals(actor: Actor, status: AppealStatus = "OPEN") {
  if (!isStaff(actor)) throw new ForbiddenError();
  const appeals = await db.appeal.findMany({
    where: { status },
    orderBy: { createdAt: status === "OPEN" ? "asc" : "desc" },
    take: 100,
    include: { user: { select: { username: true } }, resolvedBy: { select: { username: true } } },
  });
  const reportIds = appeals.flatMap((a) => (a.reportId ? [a.reportId] : []));
  const reports = new Map(
    (await db.report.findMany({ where: { id: { in: reportIds } }, select: { id: true, reason: true, resolutionNote: true } })).map((r) => [r.id, r]),
  );
  return Promise.all(
    appeals.map(async (a) => {
      const report = a.reportId ? reports.get(a.reportId) : undefined;
      return {
        ...a,
        decisionReason: report ? (report.resolutionNote ?? reportReasonLabels[report.reason]) : null,
        target: await targetInfo(a.targetType, a.targetId),
      };
    }),
  );
}

export type AppealDecision = "uphold" | "overturn";

/**
 * Reviews an appeal. The reviewer can't be involved in the target, nor be the moderator who
 * made the original decision. Overturning restores the content or lifts the suspension (with
 * the usual rank rules); either way the member is told the outcome.
 */
export async function resolveAppeal(actor: Actor, appealId: string, decision: AppealDecision, note?: string) {
  if (!isStaff(actor)) throw new ForbiddenError();
  const a = await db.appeal.findUnique({ where: { id: appealId } });
  if (!a) throw new NotFoundError();
  if (a.status !== "OPEN") throw new ConflictError("This appeal was already reviewed.");
  const report = a.reportId ? await db.report.findUnique({ where: { id: a.reportId }, select: { reporterId: true, resolvedById: true } }) : null;
  await assertNotInvolved(actor, a.targetType, a.targetId, report?.reporterId);
  const decidedBy =
    a.targetType === "USER"
      ? (await db.user.findUnique({ where: { id: a.targetId }, select: { suspendedById: true } }))?.suspendedById
      : report?.resolvedById;
  if (decidedBy === actor.id) throw new ForbiddenError("You made the original decision, so another moderator has to review this appeal.");

  // Claim the appeal first so two reviewers can't both act on it.
  const claimed = await db.appeal.updateMany({
    where: { id: a.id, status: "OPEN" },
    data: { status: decision === "overturn" ? "OVERTURNED" : "UPHELD", resolvedById: actor.id, resolvedAt: new Date(), resolutionNote: note ?? null },
  });
  if (claimed.count !== 1) throw new ConflictError("This appeal was already reviewed.");
  if (decision === "overturn") {
    try {
      // Notifies the member that their content or account is back.
      await applyAction(actor, a.targetType, a.targetId, "restore", note ?? null);
    } catch (err) {
      await db.appeal.update({ where: { id: a.id }, data: { status: "OPEN", resolvedById: null, resolvedAt: null, resolutionNote: null } });
      throw err;
    }
  } else {
    await notifyUpheld(a.userId, a.targetType, a.targetId, note ?? null);
  }
  await audit({ actorId: actor.id, action: `appeal.${decision === "overturn" ? "overturned" : "upheld"}`, entityType: a.targetType, entityId: a.targetId, metadata: { appealId, note: note ?? null } });
}

async function notifyUpheld(userId: string, type: ReportTarget, id: string, note: string | null) {
  if (type === "USER") {
    // A suspended member can't see in-app notices, so they hear back by email.
    const u = await db.user.findUnique({ where: { id: userId }, select: { email: true, username: true, profile: { select: { displayName: true } } } });
    if (!u) return;
    const tpl = suspensionAppealUpheldTemplate(u.profile?.displayName ?? u.username, note);
    await sendEmail({ to: u.email, subject: tpl.subject, text: tpl.text, kind: "appeal-decision" });
    return;
  }
  const info = await targetInfo(type, id);
  await moderationNotice(userId, `A moderator reviewed your appeal and your ${info?.noun ?? "content"} stays removed.${note ? ` Note: ${note}` : ""}`, "/notifications");
}
