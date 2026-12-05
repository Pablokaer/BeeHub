import "server-only";
import type { z } from "zod";
import type { MemberRole } from "@/generated/prisma/enums";
import type { organizationSchema } from "@/lib/validation";
import { db } from "./db";
import { audit } from "./audit";
import { ForbiddenError, NotFoundError, ValidationError, isUniqueViolation } from "./errors";
import { assertOrgPermission, blockedUserIds, canManageMember, getOrgRole, hasRank } from "./authz";
import { assertHandleAvailable } from "./handles";
import { setOrganizationTags, TagUsageChanges } from "./tags";
import { assertOwnedMedia } from "./uploads";
import { followerCount, getFollowStatus } from "./social/graph";
import { partnershipsFor } from "./partnerships";
import { closeOpenOpportunities } from "./opportunities";
import { hasStaffAccess, type Actor, type Viewer } from "./auth/types";
import { opportunityCardSelect, personSelect } from "./selects";
import { redactPeople } from "./person-visibility";
import { rateLimit } from "./security/rate-limit";
import { cancelUngrantableInvitations, isInvitationExpired } from "./invitations";

export async function createOrganization(actor: Actor, input: z.infer<typeof organizationSchema>) {
  await rateLimit("organizationCreate", actor.id);
  await assertHandleAvailable(input.slug, "slug");
  const tagUsage = new TagUsageChanges();
  try {
    const org = await db.$transaction(async (tx) => {
      await assertOwnedMedia(tx, actor, [input.logoKey, input.coverKey]);
      const o = await tx.organization.create({
        data: {
          slug: input.slug,
          name: input.name,
          type: input.type,
          tagline: input.tagline ?? null,
          description: input.description ?? null,
          industry: input.industry ?? null,
          website: input.website ?? null,
          location: input.location ?? null,
          size: input.size ?? null,
          logoKey: input.logoKey ?? null,
          coverKey: input.coverKey ?? null,
          createdById: actor.id,
          members: { create: { userId: actor.id, role: "OWNER" } },
        },
      });
      await tx.handle.create({ data: { handle: input.slug, organizationId: o.id } });
      await setOrganizationTags(o.id, input.tags, tx, tagUsage);
      return o;
    });
    await tagUsage.apply();
    await audit({ actorId: actor.id, action: "org.created", entityType: "Organization", entityId: org.id });
    return org;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError(undefined, { slug: "That name is already taken" });
    throw e;
  }
}

export async function updateOrganization(actor: Actor, organizationId: string, input: z.infer<typeof organizationSchema>) {
  await assertOrgPermission(actor, organizationId, "edit");
  const current = await db.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { slug: true, logoKey: true, coverKey: true } });
  if (input.slug !== current.slug.toLowerCase()) {
    await assertOrgPermission(actor, organizationId, "owner");
    await assertHandleAvailable(input.slug, "slug", db, { organizationId });
  }
  const tagUsage = new TagUsageChanges();
  try {
    await db.$transaction(async (tx) => {
      await assertOwnedMedia(tx, actor, [input.logoKey, input.coverKey].filter((k) => k && k !== current.logoKey && k !== current.coverKey));
      await tx.organization.update({
        where: { id: organizationId },
        data: {
          slug: input.slug,
          name: input.name,
          type: input.type,
          tagline: input.tagline ?? null,
          description: input.description ?? null,
          industry: input.industry ?? null,
          website: input.website ?? null,
          location: input.location ?? null,
          size: input.size ?? null,
          logoKey: input.logoKey ?? null,
          coverKey: input.coverKey ?? null,
        },
      });
      if (input.slug !== current.slug.toLowerCase()) {
        await tx.handle.deleteMany({ where: { organizationId } });
        await tx.handle.create({ data: { handle: input.slug, organizationId } });
      }
      await setOrganizationTags(organizationId, input.tags, tx, tagUsage);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError(undefined, { slug: "That name is already taken" });
    throw e;
  }
  await tagUsage.apply();
  await audit({ actorId: actor.id, action: "org.updated", entityType: "Organization", entityId: organizationId });
}

/**
 * Who may open an organization page: everyone, except archived ones (members and staff only)
 * and removed ones (nobody). Shared by the page and the Proxy's 404 gate (src/server/entity-gate.ts).
 */
export function canViewOrganization(viewer: Pick<Viewer, "role" | "twoFactorVerifiedAt"> | null, org: { status: string }, viewerRole: MemberRole | null) {
  if (org.status === "REMOVED") return false;
  return org.status !== "ARCHIVED" || !!viewerRole || hasStaffAccess(viewer);
}

export async function getOrganizationPage(viewer: Viewer | null, slug: string) {
  const org = await db.organization.findUnique({
    where: { slug },
    include: {
      tags: { select: { tag: { select: { slug: true, name: true } } } },
      members: {
        orderBy: [{ role: "asc" }, { createdAt: "asc" }],
        select: {
          role: true, title: true,
          user: { select: personSelect },
        },
      },
    },
  });
  if (!org || org.status === "REMOVED") return null;
  const viewerRole = await getOrgRole(viewer?.id, org.id);
  if (!canViewOrganization(viewer, org, viewerRole)) return null;
  const blocked = new Set(viewer ? await blockedUserIds(viewer.id) : []);

  const [projects, opportunities, followers, followStatus, partners] = await Promise.all([
    db.project.findMany({
      where: {
        organizationId: org.id,
        status: "ACTIVE",
        // PRIVATE projects: org EDITOR+ (who manage them by delegation) or the project's own members.
        ...(hasRank(viewerRole, "EDITOR")
          ? {}
          : { OR: [{ visibility: "PUBLIC" as const }, ...(viewer ? [{ members: { some: { userId: viewer.id } } }] : [])] }),
      },
      orderBy: { updatedAt: "desc" },
      select: { id: true, slug: true, name: true, summary: true, logoKey: true, stage: true, category: true, visibility: true },
    }),
    db.opportunity.findMany({
      where: {
        status: "OPEN",
        OR: [{ organizationId: org.id }, { project: { organizationId: org.id, status: "ACTIVE", visibility: "PUBLIC" } }],
      },
      orderBy: { publishedAt: "desc" },
      take: 20,
      select: opportunityCardSelect,
    }),
    followerCount({ organizationId: org.id }),
    getFollowStatus(viewer?.id, { organizationId: org.id }),
    partnershipsFor({ organizationId: org.id }, "ACTIVE"),
  ]);

  return redactPeople(viewer, {
    org: { ...org, members: org.members.filter((m) => m.user.status === "ACTIVE" && !blocked.has(m.user.id)) },
    viewerRole,
    projects,
    opportunities,
    followers,
    followStatus,
    partners,
  });
}


export async function listMyOrganizations(actor: Actor) {
  return db.organizationMember.findMany({
    where: { userId: actor.id, organization: { status: { not: "REMOVED" } } },
    orderBy: { createdAt: "asc" },
    select: { role: true, organization: { select: { id: true, slug: true, name: true, logoKey: true, type: true, status: true, tagline: true } } },
  });
}

export async function getOrganizationForManage(actor: Actor, slug: string) {
  const org = await db.organization.findUnique({
    where: { slug },
    include: {
      tags: { select: { tag: { select: { name: true } } } },
      members: {
        orderBy: [{ role: "asc" }, { createdAt: "asc" }],
        select: { role: true, title: true, createdAt: true, user: { select: { id: true, username: true, profile: { select: { displayName: true, avatarKey: true, avatarArt: true, headline: true } } } } },
      },
      invitations: {
        where: { status: "PENDING" },
        select: { id: true, role: true, createdAt: true, expiresAt: true, invitee: { select: { username: true, profile: { select: { displayName: true } } } } },
      },
    },
  });
  if (!org || org.status === "REMOVED") throw new NotFoundError("Organization not found.");
  const role = await assertOrgPermission(actor, org.id, "edit").catch(() => {
    throw new NotFoundError("Organization not found.");
  });
  const now = new Date();
  return { org: { ...org, invitations: org.invitations.map((i) => ({ ...i, expired: isInvitationExpired(i, now) })) }, role };
}

export async function updateOrgMemberRole(actor: Actor, organizationId: string, userId: string, role: MemberRole) {
  const actorRole = await assertOrgPermission(actor, organizationId, "manageMembers");
  const target = await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId } } });
  if (!target) throw new NotFoundError("Member not found.");
  if (userId === actor.id) throw new ValidationError("You can't change your own role.");
  if (role === "OWNER") throw new ValidationError("Use ownership transfer to make someone the owner.");
  if (!canManageMember(actorRole, target.role, role)) throw new ForbiddenError();
  await db.organizationMember.update({ where: { organizationId_userId: { organizationId, userId } }, data: { role } });
  await audit({ actorId: actor.id, action: "org.member.role_changed", entityType: "Organization", entityId: organizationId, metadata: { userId, from: target.role, to: role } });
  // SEC-19: a demoted member's pending invitations they could no longer send are cancelled.
  await cancelUngrantableInvitations(actor.id, { organizationId }, userId);
}

export async function removeOrgMember(actor: Actor, organizationId: string, userId: string) {
  const target = await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId } } });
  if (!target) throw new NotFoundError("Member not found.");
  if (userId === actor.id) {
    if (target.role === "OWNER") throw new ValidationError("Transfer ownership before leaving the organization.");
  } else {
    const actorRole = await assertOrgPermission(actor, organizationId, "manageMembers");
    if (!canManageMember(actorRole, target.role)) throw new ForbiddenError();
  }
  await db.$transaction([
    db.organizationMember.delete({ where: { organizationId_userId: { organizationId, userId } } }),
    // Control of org projects follows org roles: a former member keeps their place on the
    // team but no direct owner/admin role over the org's projects.
    db.projectMember.updateMany({
      where: { userId, role: { in: ["OWNER", "ADMIN"] }, project: { organizationId } },
      data: { role: "EDITOR" },
    }),
  ]);
  await audit({ actorId: actor.id, action: userId === actor.id ? "org.member.left" : "org.member.removed", entityType: "Organization", entityId: organizationId, metadata: { userId } });
  await cancelUngrantableInvitations(actor.id, { organizationId }, userId);
}

export async function transferOrgOwnership(actor: Actor, organizationId: string, newOwnerId: string) {
  await assertOrgPermission(actor, organizationId, "owner");
  const target = await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId: newOwnerId } } });
  if (!target || newOwnerId === actor.id) throw new ValidationError("Choose another member of the organization.");
  await db.$transaction([
    db.organizationMember.update({ where: { organizationId_userId: { organizationId, userId: newOwnerId } }, data: { role: "OWNER" } }),
    db.organizationMember.update({ where: { organizationId_userId: { organizationId, userId: actor.id } }, data: { role: "ADMIN" } }),
  ]);
  await audit({ actorId: actor.id, action: "org.ownership_transferred", entityType: "Organization", entityId: organizationId, metadata: { to: newOwnerId } });
  // The former owner is now an admin: their pending admin invitations are cancelled.
  await cancelUngrantableInvitations(actor.id, { organizationId }, actor.id);
}

export async function setOrganizationArchived(actor: Actor, organizationId: string, archived: boolean) {
  await assertOrgPermission(actor, organizationId, "owner");
  await db.organization.update({ where: { id: organizationId }, data: { status: archived ? "ARCHIVED" : "ACTIVE" } });
  if (archived) {
    // Everything the organization owns follows it: its own opportunities and those of its projects.
    await closeOpenOpportunities({ organizationId }, actor.id);
    await closeOpenOpportunities({ project: { organizationId } }, actor.id);
  }
  await audit({ actorId: actor.id, action: archived ? "org.archived" : "org.restored", entityType: "Organization", entityId: organizationId });
}
