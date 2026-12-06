import "server-only";
import type { MemberRole } from "@/generated/prisma/enums";
import { db } from "./db";
import { audit } from "./audit";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError, isUniqueViolation } from "./errors";
import { assertOrgPermission, assertProjectPermission, canManageMember, getOrgRole, getProjectRole, hasRank, isBlockedEitherWay } from "./authz";
import { notify } from "./notifications";
import { rateLimit } from "./security/rate-limit";
import type { Actor } from "./auth/types";

/** SEC-19: a pending invitation can be accepted for this many days after it was sent. */
export const INVITATION_EXPIRY_DAYS = 14;
const DAY_MS = 86_400_000;

export function invitationExpiresAt(now = new Date()) {
  return new Date(now.getTime() + INVITATION_EXPIRY_DAYS * DAY_MS);
}

export function isInvitationExpired(inv: { expiresAt: Date }, now = new Date()) {
  return inv.expiresAt.getTime() <= now.getTime();
}

/**
 * An expired invitation is still PENDING until the purge deletes it, and the partial unique index allows
 * one PENDING invitation per person and team: close the expired one so the person can be invited again.
 */
async function closeExpiredInvitation(where: { projectId: string } | { organizationId: string }, inviteeId: string) {
  const now = new Date();
  await db.invitation.updateMany({ where: { ...where, inviteeId, status: "PENDING", expiresAt: { lte: now } }, data: { status: "CANCELED", respondedAt: now } });
}

type InviteInput = { username: string; role: MemberRole; title?: string | undefined; message?: string | undefined };

async function findInvitee(actor: Actor, username: string) {
  const user = await db.user.findUnique({ where: { username }, select: { id: true, status: true } });
  if (!user || user.status !== "ACTIVE") throw new ValidationError(undefined, { username: "No active member with that username" });
  if (user.id === actor.id) throw new ValidationError(undefined, { username: "You're already on the team" });
  if (await isBlockedEitherWay(actor.id, user.id)) throw new ValidationError(undefined, { username: "No active member with that username" });
  return user;
}

function assertGrantable(actorRole: MemberRole, role: MemberRole) {
  if (role === "OWNER") throw new ValidationError(undefined, { role: "Invite as admin, editor or member" });
  if (actorRole !== "OWNER" && hasRank(role, actorRole)) throw new ForbiddenError("You can only invite people with a role below yours.");
}

export async function inviteToProject(actor: Actor, projectId: string, input: InviteInput) {
  const actorRole = await assertProjectPermission(actor, projectId, "manageMembers");
  assertGrantable(actorRole, input.role);
  await rateLimit("invitation", actor.id);
  const invitee = await findInvitee(actor, input.username);
  const existing = await db.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: invitee.id } } });
  if (existing) throw new ValidationError(undefined, { username: "Already a member of this project" });
  const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } });
  await closeExpiredInvitation({ projectId }, invitee.id);
  try {
    const inv = await db.invitation.create({
      data: { type: "PROJECT_MEMBER", projectId, inviteeId: invitee.id, inviterId: actor.id, role: input.role, title: input.title ?? null, message: input.message ?? null, expiresAt: invitationExpiresAt() },
    });
    await notify({ userId: invitee.id, type: "INVITATION", actorId: actor.id, href: "/network/invitations", text: { key: "invitation", values: { entity: project.name } } });
    await audit({ actorId: actor.id, action: "project.member.invited", entityType: "Project", entityId: projectId, metadata: { inviteeId: invitee.id, role: input.role } });
    return inv;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("This person already has a pending invitation.");
    throw e;
  }
}

export async function inviteToOrganization(actor: Actor, organizationId: string, input: InviteInput) {
  const actorRole = await assertOrgPermission(actor, organizationId, "manageMembers");
  assertGrantable(actorRole, input.role);
  await rateLimit("invitation", actor.id);
  const invitee = await findInvitee(actor, input.username);
  const existing = await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId: invitee.id } } });
  if (existing) throw new ValidationError(undefined, { username: "Already a member of this organization" });
  const org = await db.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });
  await closeExpiredInvitation({ organizationId }, invitee.id);
  try {
    const inv = await db.invitation.create({
      data: { type: "ORG_MEMBER", organizationId, inviteeId: invitee.id, inviterId: actor.id, role: input.role, title: input.title ?? null, message: input.message ?? null, expiresAt: invitationExpiresAt() },
    });
    await notify({ userId: invitee.id, type: "INVITATION", actorId: actor.id, href: "/network/invitations", text: { key: "invitation", values: { entity: org.name } } });
    await audit({ actorId: actor.id, action: "org.member.invited", entityType: "Organization", entityId: organizationId, metadata: { inviteeId: invitee.id, role: input.role } });
    return inv;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError("This person already has a pending invitation.");
    throw e;
  }
}

/** An invitation only grants a role while its inviter could still grant it today (same rule as `assertGrantable`). */
async function inviterCanStillGrant(inv: { inviterId: string | null; projectId: string | null; organizationId: string | null; role: MemberRole }) {
  if (!inv.inviterId || inv.role === "OWNER") return false;
  const inviter = await db.user.findUnique({ where: { id: inv.inviterId }, select: { status: true } });
  if (inviter?.status !== "ACTIVE") return false;
  const inviterRole = inv.projectId
    ? await getProjectRole(inv.inviterId, inv.projectId)
    : inv.organizationId
      ? await getOrgRole(inv.inviterId, inv.organizationId)
      : null;
  return !!inviterRole && hasRank(inviterRole, "ADMIN") && canManageMember(inviterRole, inv.role, inv.role);
}

export async function respondToInvitation(actor: Actor, invitationId: string, accept: boolean) {
  const inv = await db.invitation.findUnique({
    where: { id: invitationId },
    include: { project: { select: { name: true, slug: true, status: true } }, organization: { select: { name: true, slug: true, status: true } } },
  });
  if (!inv || inv.inviteeId !== actor.id || inv.status !== "PENDING") throw new NotFoundError("This invitation is no longer available.");
  const entityActive = inv.project ? inv.project.status === "ACTIVE" : inv.organization?.status === "ACTIVE";
  // An expired invitation can still be declined (that clears it from the list) but never accepted.
  if (accept && isInvitationExpired(inv)) throw new NotFoundError("This invitation has expired. Ask the team to invite you again.");
  if (accept && !entityActive) throw new NotFoundError("This team is no longer active.");
  if (accept && !(await inviterCanStillGrant(inv))) {
    // The inviter was removed, demoted or suspended since sending it: the invitation no longer grants anything.
    // Guarded on PENDING so a concurrent accept/decline/cancel isn't overwritten and the void is recorded once.
    const voided = await db.invitation.updateMany({ where: { id: inv.id, status: "PENDING" }, data: { status: "CANCELED", respondedAt: new Date() } });
    if (voided.count) await audit({ actorId: actor.id, action: "invitation.voided", entityType: "Invitation", entityId: inv.id, metadata: { inviterId: inv.inviterId, role: inv.role } });
    throw new NotFoundError("This invitation is no longer valid.");
  }

  await db.$transaction(async (tx) => {
    // Guarded on PENDING (and, to accept, not yet expired): an invitation cancelled at its inviter's demotion
    // or removal while this request ran is not accepted after all.
    const now = new Date();
    const answered = await tx.invitation.updateMany({
      where: { id: inv.id, status: "PENDING", ...(accept ? { expiresAt: { gt: now } } : {}) },
      data: { status: accept ? "ACCEPTED" : "DECLINED", respondedAt: now },
    });
    if (!answered.count) throw new NotFoundError("This invitation is no longer available.");
    if (!accept) return;
    if (inv.projectId) {
      await tx.projectMember.upsert({
        where: { projectId_userId: { projectId: inv.projectId, userId: actor.id } },
        create: { projectId: inv.projectId, userId: actor.id, role: inv.role, title: inv.title },
        update: {},
      });
    } else if (inv.organizationId) {
      await tx.organizationMember.upsert({
        where: { organizationId_userId: { organizationId: inv.organizationId, userId: actor.id } },
        create: { organizationId: inv.organizationId, userId: actor.id, role: inv.role, title: inv.title },
        update: {},
      });
    }
    if (inv.inviterId) {
      const me = await tx.profile.findUnique({ where: { userId: actor.id }, select: { displayName: true } });
      const name = inv.project?.name ?? inv.organization?.name;
      const href = inv.project ? `/p/${inv.project.slug}` : `/o/${inv.organization?.slug ?? ""}`;
      await notify({ userId: inv.inviterId, type: "INVITATION_ACCEPTED", actorId: actor.id, href, text: { key: "invitationAccepted", values: { name: me?.displayName, entity: name } } }, tx);
    }
  });
  await audit({ actorId: actor.id, action: accept ? "invitation.accepted" : "invitation.declined", entityType: "Invitation", entityId: inv.id });
  return inv;
}

export async function cancelInvitation(actor: Actor, invitationId: string) {
  const inv = await db.invitation.findUnique({ where: { id: invitationId } });
  if (!inv || inv.status !== "PENDING") throw new NotFoundError("This invitation is no longer pending.");
  if (inv.projectId) await assertProjectPermission(actor, inv.projectId, "manageMembers");
  else if (inv.organizationId) await assertOrgPermission(actor, inv.organizationId, "manageMembers");
  await db.invitation.update({ where: { id: inv.id }, data: { status: "CANCELED", respondedAt: new Date() } });
}

/**
 * SEC-19: cancels the pending invitations that their inviter could no longer grant today (same rule as
 * when one is accepted), after a change that may have lowered someone's role: a demotion, a removal, an
 * ownership transfer or a project moving in or out of an organization. `scope` is the team whose roles
 * changed; an organization scope also covers the projects it owns, whose roles follow org roles. With
 * `inviterId`, only that member's invitations are checked.
 */
export async function cancelUngrantableInvitations(actorId: string, scope: { projectId: string } | { organizationId: string }, inviterId?: string) {
  const team = "projectId" in scope ? { projectId: scope.projectId } : { OR: [{ organizationId: scope.organizationId }, { project: { organizationId: scope.organizationId } }] };
  const pending = await db.invitation.findMany({
    where: { status: "PENDING", ...(inviterId ? { inviterId } : {}), ...team },
    select: { id: true, inviterId: true, projectId: true, organizationId: true, role: true },
  });
  const stale: string[] = [];
  for (const inv of pending) if (!(await inviterCanStillGrant(inv))) stale.push(inv.id);
  if (!stale.length) return 0;
  const now = new Date();
  const { count } = await db.invitation.updateMany({ where: { id: { in: stale }, status: "PENDING" }, data: { status: "CANCELED", respondedAt: now } });
  if (count) {
    const [entityType, entityId] = "projectId" in scope ? ["Project", scope.projectId] : ["Organization", scope.organizationId];
    await audit({ actorId, action: "invitation.canceled_inviter_lost_rights", entityType, entityId, metadata: { inviterId: inviterId ?? null, invitationIds: stale } });
  }
  return count;
}

export async function listMyInvitations(actor: Actor) {
  const now = new Date();
  const rows = await db.invitation.findMany({
    where: { inviteeId: actor.id, status: "PENDING" },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, type: true, role: true, title: true, message: true, createdAt: true, expiresAt: true,
      project: { select: { slug: true, name: true, summary: true, logoKey: true, status: true } },
      organization: { select: { slug: true, name: true, tagline: true, logoKey: true, status: true } },
      inviter: { select: { username: true, profile: { select: { displayName: true } } } },
    },
  });
  return rows.map((r) => ({ ...r, expired: isInvitationExpired(r, now) }));
}
