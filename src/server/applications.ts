import "server-only";
import type { z } from "zod";
import type { ApplicationStatus } from "@/generated/prisma/enums";
import type { applicationSchema } from "@/lib/validation";
import { applicationStatusLabels } from "@/lib/constants";
import { db } from "./db";
import { audit } from "./audit";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, isUniqueViolation } from "./errors";
import { assertActiveOrgPermission, blockedUserIds, isBlockedEitherWay, isBlockedWithAny } from "./authz";
import { notify } from "./notifications";
import { recordFunnelEvent } from "./funnel";
import { rateLimit } from "./security/rate-limit";
import { canManageOpportunity, opportunityManagers } from "./opportunities";
import { isAcceptingApplications } from "./opportunity-visibility";
import { userCardSelect } from "./selects";
import type { Actor } from "./auth/types";
import type { NotificationKey, NotificationText } from "./notification-text";

/** The APPLICATION_STATUS notification for every status but ACCEPTED (which welcomes the applicant). */
const STATUS_NOTIFICATION: Record<Exclude<ApplicationStatus, "ACCEPTED">, NotificationKey> = {
  RECEIVED: "applicationBackToReceived",
  IN_REVIEW: "applicationInReview",
  CONTACTED: "applicationContacted",
  REJECTED: "applicationDeclined",
  WITHDRAWN: "applicationWithdrawn",
};

/** Allowed transitions for the opportunity owner. WITHDRAWN is set only by the applicant. */
export const STATUS_FLOW: Record<ApplicationStatus, ApplicationStatus[]> = {
  RECEIVED: ["IN_REVIEW", "CONTACTED", "ACCEPTED", "REJECTED"],
  IN_REVIEW: ["CONTACTED", "ACCEPTED", "REJECTED"],
  CONTACTED: ["IN_REVIEW", "ACCEPTED", "REJECTED"],
  ACCEPTED: ["REJECTED"],
  REJECTED: ["IN_REVIEW"],
  WITHDRAWN: [],
};

export async function applyToOpportunity(actor: Actor, input: z.infer<typeof applicationSchema>) {
  const o = await db.opportunity.findUnique({
    where: { id: input.opportunityId },
    select: {
      id: true, title: true, status: true, deadline: true, projectId: true, organizationId: true, createdById: true,
      project: { select: { visibility: true, status: true } },
      organization: { select: { status: true } },
      createdBy: { select: { status: true } },
    },
  });
  if (!o || o.status === "REMOVED" || o.status === "DRAFT") throw new NotFoundError("Opportunity not found.");
  if (o.project && (o.project.visibility !== "PUBLIC" || o.project.status !== "ACTIVE")) throw new NotFoundError("Opportunity not found.");
  // Archived or removed owners take no new applications (same rule as getOpportunity's visibility).
  if (o.organization && o.organization.status !== "ACTIVE") throw new NotFoundError("Opportunity not found.");
  if (!o.project && !o.organization && o.createdBy && o.createdBy.status !== "ACTIVE") throw new NotFoundError("Opportunity not found.");
  if (!isAcceptingApplications(o)) throw new ValidationError("This opportunity is no longer accepting applications.");
  if (await canManageOpportunity(actor, o)) throw new ValidationError("You manage this opportunity, so you can't apply to it.");
  // Blocked either way with the creator or any current manager: the opportunity doesn't exist for this applicant.
  if (await isBlockedWithAny(actor.id, [...(o.createdById ? [o.createdById] : []), ...(await opportunityManagers(o))])) {
    throw new NotFoundError("Opportunity not found.");
  }
  if (input.organizationId) await assertActiveOrgPermission(actor, input.organizationId, "publish");
  await rateLimit("application", actor.id);

  const existing = await db.application.findUnique({ where: { opportunityId_applicantId: { opportunityId: o.id, applicantId: actor.id } } });
  if (existing && existing.status !== "WITHDRAWN") throw new ConflictError("You've already applied to this opportunity.");

  let applicationId: string;
  try {
    applicationId = await db.$transaction(async (tx) => {
      const data = { message: input.message, portfolioUrl: input.portfolioUrl ?? null, organizationId: input.organizationId ?? null, status: "RECEIVED" as const };
      let app: { id: string };
      if (existing) {
        // Only from WITHDRAWN: a concurrent re-application already moved it on.
        const { count } = await tx.application.updateMany({ where: { id: existing.id, status: "WITHDRAWN" }, data });
        if (count !== 1) throw new ConflictError("You've already applied to this opportunity.");
        app = existing;
      } else {
        app = await tx.application.create({ data: { ...data, opportunityId: o.id, applicantId: actor.id } });
      }
      await tx.applicationEvent.create({ data: { applicationId: app.id, actorId: actor.id, fromStatus: existing?.status ?? null, toStatus: "RECEIVED" } });
      return app.id;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("You've already applied to this opportunity.");
    throw e;
  }

  const [me, org] = await Promise.all([
    db.profile.findUnique({ where: { userId: actor.id }, select: { displayName: true } }),
    input.organizationId ? db.organization.findUnique({ where: { id: input.organizationId }, select: { name: true } }) : null,
  ]);
  const text: NotificationText = org
    ? { key: "applicationReceivedVia", values: { org: org.name, member: me?.displayName, title: o.title } }
    : { key: "applicationReceived", values: { name: me?.displayName, title: o.title } };
  for (const userId of await opportunityManagers(o)) {
    await notify({ userId, type: "APPLICATION_RECEIVED", actorId: actor.id, href: `/applications/received?opportunity=${o.id}`, text });
  }
  await audit({ actorId: actor.id, action: "application.submitted", entityType: "Application", entityId: applicationId, metadata: { opportunityId: o.id } });
  await recordFunnelEvent(actor.id, "APPLICATION_SENT");
  return { id: applicationId };
}

export async function withdrawApplication(actor: Actor, applicationId: string) {
  const app = await db.application.findUnique({ where: { id: applicationId } });
  if (!app || app.applicantId !== actor.id) throw new NotFoundError("Application not found.");
  if (app.status === "WITHDRAWN") return;
  if (app.status === "ACCEPTED" || app.status === "REJECTED") throw new ValidationError("This application has already been decided.");
  // Withdrawing is always the applicant's right, blocks or not; only a decision made meanwhile stops it.
  await db.$transaction(async (tx) => {
    const { count } = await tx.application.updateMany({ where: { id: app.id, status: app.status }, data: { status: "WITHDRAWN" } });
    if (count !== 1) throw new ConflictError("This application changed meanwhile. Reload and try again.");
    await tx.applicationEvent.create({ data: { applicationId: app.id, actorId: actor.id, fromStatus: app.status, toStatus: "WITHDRAWN" } });
  });
}

export async function updateApplicationStatus(
  actor: Actor,
  applicationId: string,
  status: ApplicationStatus,
  opts: { note?: string | undefined; addToTeam?: boolean | undefined; markFilled?: boolean | undefined } = {},
) {
  const app = await db.application.findUnique({
    where: { id: applicationId },
    include: {
      opportunity: {
        select: {
          id: true, title: true, projectId: true, organizationId: true, createdById: true, status: true,
          project: { select: { name: true, slug: true, status: true } },
          organization: { select: { status: true } },
        },
      },
    },
  });
  if (!app) throw new NotFoundError("Application not found.");
  if (!(await canManageOpportunity(actor, app.opportunity))) throw new ForbiddenError();
  // Blocked either way: the received list hides the application, so it can't be decided by id either (F-22).
  if (await isBlockedEitherWay(actor.id, app.applicantId)) throw new NotFoundError("Application not found.");
  if (app.opportunity.status === "REMOVED") throw new ValidationError("This opportunity was removed, so its applications can't be updated.");
  // Decisions belong to live owners: an archived or removed project/organization can't accept or reject anyone.
  const owner = app.opportunity.project ?? app.opportunity.organization;
  if (owner && owner.status !== "ACTIVE") {
    throw new ValidationError(`This ${app.opportunity.project ? "project" : "organization"} is no longer active, so its applications can't be updated.`);
  }
  if (!STATUS_FLOW[app.status].includes(status)) {
    throw new ValidationError(`An application that is “${applicationStatusLabels[app.status]}” can't be changed to “${applicationStatusLabels[status]}”.`);
  }
  if (status === "ACCEPTED") {
    const applicant = await db.user.findUnique({ where: { id: app.applicantId }, select: { status: true } });
    if (applicant?.status !== "ACTIVE") throw new ValidationError("This applicant's account is no longer active, so the application can't be accepted.");
  }
  // Marking filled follows the opportunity's own status rules: an archived one is reopened as closed first.
  if (status === "ACCEPTED" && opts.markFilled && !["OPEN", "CLOSED", "FILLED"].includes(app.opportunity.status)) {
    throw new ValidationError("Only an open or closed opportunity can be marked as filled.");
  }
  const o = app.opportunity;
  await db.$transaction(async (tx) => {
    // From the status that was checked only: a concurrent decision or withdrawal wins (F-22).
    const { count } = await tx.application.updateMany({ where: { id: app.id, status: app.status }, data: { status } });
    if (count !== 1) throw new ConflictError("This application changed meanwhile. Reload and try again.");
    await tx.applicationEvent.create({ data: { applicationId: app.id, actorId: actor.id, fromStatus: app.status, toStatus: status, note: opts.note ?? null } });
    if (status === "ACCEPTED" && o.projectId && opts.addToTeam !== false) {
      // Associate the new collaborator with the opportunity they filled.
      await tx.projectMember.upsert({
        where: { projectId_userId: { projectId: o.projectId, userId: app.applicantId } },
        create: { projectId: o.projectId, userId: app.applicantId, role: "MEMBER", title: o.title.slice(0, 80), opportunityId: o.id },
        update: { opportunityId: o.id },
      });
    }
    if (status === "ACCEPTED" && opts.markFilled) {
      await tx.opportunity.update({ where: { id: o.id }, data: { status: "FILLED", filledById: app.applicantId, closedAt: new Date() } });
    }
  });
  await notify({
    userId: app.applicantId,
    type: "APPLICATION_STATUS",
    actorId: actor.id,
    href: "/applications",
    text:
      status === "ACCEPTED"
        ? o.project
          ? { key: "applicationAcceptedProject", values: { title: o.title, project: o.project.name } }
          : { key: "applicationAccepted", values: { title: o.title } }
        : { key: STATUS_NOTIFICATION[status], values: { title: o.title } },
  });
  await audit({ actorId: actor.id, action: "application.status_changed", entityType: "Application", entityId: app.id, metadata: { from: app.status, to: status } });
  if (status === "ACCEPTED") await recordFunnelEvent(app.applicantId, "APPLICATION_ACCEPTED");
}

const ownerSelect = {
  project: { select: { slug: true, name: true, logoKey: true } },
  organization: { select: { slug: true, name: true, logoKey: true } },
  createdBy: { select: { username: true, profile: { select: { displayName: true, avatarKey: true, avatarArt: true } } } },
} as const;

export async function listSentApplications(actor: Actor) {
  return db.application.findMany({
    where: { applicantId: actor.id },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true, status: true, message: true, createdAt: true, updatedAt: true,
      organization: { select: { name: true, slug: true } },
      opportunity: { select: { id: true, title: true, status: true, collaborationType: true, ...ownerSelect } },
      events: { orderBy: { createdAt: "asc" }, select: { toStatus: true, createdAt: true } },
    },
  });
}

/** Applications for every opportunity the actor manages (optionally filtered). */
export async function listReceivedApplications(actor: Actor, filter: { opportunityId?: string | undefined; status?: ApplicationStatus | undefined } = {}) {
  const [projects, orgs] = await Promise.all([
    db.projectMember.findMany({ where: { userId: actor.id, role: { in: ["OWNER", "ADMIN", "EDITOR"] } }, select: { projectId: true } }),
    db.organizationMember.findMany({ where: { userId: actor.id, role: { in: ["OWNER", "ADMIN", "EDITOR"] } }, select: { organizationId: true } }),
  ]);
  const orgIds = orgs.map((o) => o.organizationId);
  const orgProjects = orgIds.length ? await db.project.findMany({ where: { organizationId: { in: orgIds } }, select: { id: true } }) : [];
  const projectIds = [...new Set([...projects.map((p) => p.projectId), ...orgProjects.map((p) => p.id)])];
  const blocked = await blockedUserIds(actor.id);
  return db.application.findMany({
    where: {
      ...(blocked.length ? { applicantId: { notIn: blocked } } : {}),
      ...(filter.status ? { status: filter.status } : { status: { not: "WITHDRAWN" } }),
      ...(filter.opportunityId ? { opportunityId: filter.opportunityId } : {}),
      opportunity: {
        OR: [
          { projectId: null, organizationId: null, createdById: actor.id },
          { projectId: { in: projectIds } },
          { organizationId: { in: orgIds } },
        ],
      },
    },
    orderBy: [{ createdAt: "desc" }],
    select: {
      id: true, status: true, message: true, portfolioUrl: true, createdAt: true, updatedAt: true,
      applicant: { select: { ...userCardSelect, skills: { where: { kind: "SKILL" }, take: 8, select: { tag: { select: { slug: true, name: true } } } } } },
      organization: { select: { name: true, slug: true, logoKey: true } },
      opportunity: { select: { id: true, title: true, projectId: true, status: true, ...ownerSelect } },
      events: { orderBy: { createdAt: "asc" }, select: { fromStatus: true, toStatus: true, note: true, createdAt: true, actor: { select: { profile: { select: { displayName: true } } } } } },
    },
  });
}

/** True when the two users are linked through an application (either direction). */
export async function haveApplicationRelation(a: string, b: string) {
  const n = await db.application.count({
    where: {
      OR: [
        { applicantId: a, opportunity: { OR: [{ createdById: b }, { project: { members: { some: { userId: b, role: { in: ["OWNER", "ADMIN", "EDITOR"] } } } } }, { organization: { members: { some: { userId: b, role: { in: ["OWNER", "ADMIN", "EDITOR"] } } } } }] } },
        { applicantId: b, opportunity: { OR: [{ createdById: a }, { project: { members: { some: { userId: a, role: { in: ["OWNER", "ADMIN", "EDITOR"] } } } } }, { organization: { members: { some: { userId: a, role: { in: ["OWNER", "ADMIN", "EDITOR"] } } } } }] } },
      ],
    },
  });
  return n > 0;
}
