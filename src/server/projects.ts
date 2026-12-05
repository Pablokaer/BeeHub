import "server-only";
import type { z } from "zod";
import type { MemberRole } from "@/generated/prisma/enums";
import type { projectSchema } from "@/lib/validation";
import { db } from "./db";
import { audit } from "./audit";
import { recordFunnelEvent } from "./funnel";
import { ForbiddenError, NotFoundError, ValidationError, isUniqueViolation } from "./errors";
import { assertActiveOrgPermission, assertOrgPermission, assertProjectPermission, blockedUserIds, canManageMember, getProjectRole } from "./authz";
import { assertHandleAvailable } from "./handles";
import { setProjectTags, TagUsageChanges } from "./tags";
import { assertOwnedMedia } from "./uploads";
import { followerCount, getFollowStatus } from "./social/graph";
import { partnershipsFor } from "./partnerships";
import { closeOpenOpportunities } from "./opportunities";
import { opportunityCardSelect, personSelect, projectCardSelect } from "./selects";
import { redactPeople } from "./person-visibility";
import { hasStaffAccess, type Actor, type Viewer } from "./auth/types";
import { rateLimit } from "./security/rate-limit";
import { cancelUngrantableInvitations, isInvitationExpired } from "./invitations";

function projectData(input: z.infer<typeof projectSchema>) {
  return {
    slug: input.slug,
    name: input.name,
    summary: input.summary,
    description: input.description ?? null,
    goals: input.goals ?? null,
    needs: input.needs ?? null,
    category: input.category,
    stage: input.stage,
    visibility: input.visibility,
    websiteUrl: input.websiteUrl ?? null,
    repoUrl: input.repoUrl ?? null,
    isOpenSource: input.isOpenSource,
    acceptsBeginners: input.acceptsBeginners,
    logoKey: input.logoKey ?? null,
    coverKey: input.coverKey ?? null,
  };
}

export async function createProject(actor: Actor, input: z.infer<typeof projectSchema>) {
  if (input.organizationId) await assertActiveOrgPermission(actor, input.organizationId, "publish");
  await rateLimit("projectCreate", actor.id);
  await assertHandleAvailable(input.slug, "slug");
  const tagUsage = new TagUsageChanges();
  try {
    const project = await db.$transaction(async (tx) => {
      await assertOwnedMedia(tx, actor, [input.logoKey, input.coverKey]);
      const p = await tx.project.create({
        data: {
          ...projectData(input),
          organizationId: input.organizationId ?? null,
          createdById: actor.id,
          // An org project is owned by its organization (org OWNER/ADMIN act as owner), so its
          // creator joins as ADMIN and loses control if they leave the org.
          members: { create: { userId: actor.id, role: input.organizationId ? "ADMIN" : "OWNER", title: "Founder" } },
        },
      });
      await tx.handle.create({ data: { handle: input.slug, projectId: p.id } });
      await setProjectTags(p.id, "TECH", input.tech, tx, tagUsage);
      await setProjectTags(p.id, "TOPIC", input.topics, tx, tagUsage);
      return p;
    });
    await tagUsage.apply();
    await audit({ actorId: actor.id, action: "project.created", entityType: "Project", entityId: project.id });
    await recordFunnelEvent(actor.id, "PROJECT_CREATED");
    return project;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError(undefined, { slug: "That name is already taken" });
    throw e;
  }
}

export async function updateProject(actor: Actor, projectId: string, input: z.infer<typeof projectSchema>) {
  await assertProjectPermission(actor, projectId, "edit");
  const current = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, logoKey: true, coverKey: true, organizationId: true, visibility: true } });
  const slugChanged = input.slug !== current.slug.toLowerCase();
  if (slugChanged) {
    await assertProjectPermission(actor, projectId, "owner");
    await assertHandleAvailable(input.slug, "slug", db, { projectId });
  }
  const nextOrganizationId = input.organizationId ?? null;
  const orgChanged = nextOrganizationId !== current.organizationId;
  if (orgChanged) {
    await assertProjectPermission(actor, projectId, "owner");
    // Taking a project out of its organization is the org owner's call, not any org admin's.
    if (current.organizationId) await assertOrgPermission(actor, current.organizationId, "owner");
    if (input.organizationId) await assertActiveOrgPermission(actor, input.organizationId, "publish");
  }
  const tagUsage = new TagUsageChanges();
  try {
    await db.$transaction(async (tx) => {
      await assertOwnedMedia(tx, actor, [input.logoKey, input.coverKey].filter((k) => k && k !== current.logoKey && k !== current.coverKey));
      await tx.project.update({ where: { id: projectId }, data: { ...projectData(input), organizationId: nextOrganizationId } });
      if (orgChanged && nextOrganizationId) {
        // Joining an organization hands ownership to it: no direct OWNER on org projects.
        await tx.projectMember.updateMany({ where: { projectId, role: "OWNER" }, data: { role: "ADMIN" } });
      } else if (orgChanged) {
        // Detached from its organization: whoever detached it becomes the direct owner.
        await tx.projectMember.upsert({
          where: { projectId_userId: { projectId, userId: actor.id } },
          create: { projectId, userId: actor.id, role: "OWNER" },
          update: { role: "OWNER" },
        });
      }
      if (slugChanged) {
        await tx.handle.deleteMany({ where: { projectId } });
        await tx.handle.create({ data: { handle: input.slug, projectId } });
      }
      await setProjectTags(projectId, "TECH", input.tech, tx, tagUsage);
      await setProjectTags(projectId, "TOPIC", input.topics, tx, tagUsage);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError(undefined, { slug: "That name is already taken" });
    throw e;
  }
  await tagUsage.apply();
  // A private project can't recruit publicly: its open opportunities close with it.
  if (current.visibility === "PUBLIC" && input.visibility === "PRIVATE") await closeOpenOpportunities({ projectId }, actor.id);
  await audit({ actorId: actor.id, action: "project.updated", entityType: "Project", entityId: projectId });
  if (orgChanged) {
    await audit({ actorId: actor.id, action: "project.moved", entityType: "Project", entityId: projectId, metadata: { from: current.organizationId, to: nextOrganizationId } });
    // Roles on the project changed (direct owners demoted, or org roles no longer delegated): re-check every pending invitation.
    await cancelUngrantableInvitations(actor.id, { projectId });
  }
}

/**
 * Who may open a project page: public projects are open to everyone, private ones to their
 * team and staff; archived ones only to their team and staff; removed ones to nobody.
 * Shared by the project page and the Proxy's 404 gate (src/server/entity-gate.ts).
 */
export function canViewProject(viewer: Pick<Viewer, "role" | "twoFactorVerifiedAt"> | null, project: { visibility: string; status: string }, viewerRole: MemberRole | null) {
  if (project.status === "REMOVED") return false;
  const insider = !!viewerRole || hasStaffAccess(viewer);
  if (project.visibility !== "PUBLIC" && !insider) return false;
  return project.status !== "ARCHIVED" || insider;
}

/** Public project page data. Private projects are only visible to their team (and staff). */
export async function getProjectPage(viewer: Viewer | null, slug: string) {
  const project = await db.project.findUnique({
    where: { slug },
    include: {
      tags: { select: { kind: true, tag: { select: { slug: true, name: true } } } },
      images: { orderBy: { position: "asc" } },
      organization: { select: { id: true, slug: true, name: true, logoKey: true, status: true } },
      createdBy: { select: personSelect },
      members: {
        orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
        select: {
          role: true, title: true, joinedAt: true,
          user: { select: personSelect },
        },
      },
    },
  });
  if (!project || project.status === "REMOVED") return null;
  const viewerRole = await getProjectRole(viewer?.id, project.id);
  if (!canViewProject(viewer, project, viewerRole)) return null;
  const blocked = new Set(viewer ? await blockedUserIds(viewer.id) : []);

  const [opportunities, partners, followers, followStatus] = await Promise.all([
    db.opportunity.findMany({
      where: { projectId: project.id, status: viewerRole ? { in: ["OPEN", "DRAFT", "CLOSED", "FILLED"] } : "OPEN" },
      orderBy: [{ status: "asc" }, { publishedAt: "desc" }],
      select: opportunityCardSelect,
    }),
    partnershipsFor({ projectId: project.id }, "ACTIVE"),
    followerCount({ projectId: project.id }),
    getFollowStatus(viewer?.id, { projectId: project.id }),
  ]);

  return redactPeople(viewer, {
    project: { ...project, members: project.members.filter((m) => m.user.status === "ACTIVE" && !blocked.has(m.user.id)) },
    viewerRole,
    opportunities,
    partners,
    followers,
    followStatus,
  });
}

export async function getProjectForManage(actor: Actor, slug: string) {
  const project = await db.project.findUnique({
    where: { slug },
    include: {
      tags: { select: { kind: true, tag: { select: { name: true } } } },
      images: { orderBy: { position: "asc" } },
      organization: { select: { id: true, slug: true, name: true } },
      members: {
        orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
        select: {
          role: true, title: true, joinedAt: true, opportunityId: true,
          opportunity: { select: { id: true, title: true } },
          user: { select: { id: true, username: true, profile: { select: { displayName: true, avatarKey: true, avatarArt: true, headline: true } } } },
        },
      },
      invitations: {
        where: { status: "PENDING" },
        orderBy: { createdAt: "desc" },
        select: { id: true, role: true, title: true, createdAt: true, expiresAt: true, invitee: { select: { username: true, profile: { select: { displayName: true, avatarKey: true, avatarArt: true } } } } },
      },
    },
  });
  if (!project || project.status === "REMOVED") throw new NotFoundError("Project not found.");
  const role = await getProjectRole(actor.id, project.id);
  if (!role || role === "MEMBER") throw new NotFoundError("Project not found.");
  const now = new Date();
  return { project: { ...project, invitations: project.invitations.map((i) => ({ ...i, expired: isInvitationExpired(i, now) })) }, role };
}

export async function listMyProjects(actor: Actor) {
  const [memberships, followed] = await Promise.all([
    db.projectMember.findMany({
      where: { userId: actor.id, project: { status: { not: "REMOVED" } } },
      orderBy: { joinedAt: "desc" },
      select: { role: true, title: true, project: { select: { ...projectCardSelect, status: true } } },
    }),
    db.follow.findMany({
      where: { followerId: actor.id, projectId: { not: null }, project: { status: "ACTIVE", visibility: "PUBLIC" } },
      orderBy: { createdAt: "desc" },
      select: { project: { select: projectCardSelect } },
    }),
  ]);
  return { memberships, followed: followed.flatMap((f) => (f.project ? [f.project] : [])) };
}

// ───────────── Gallery ─────────────

export async function addProjectImage(actor: Actor, projectId: string, key: string, caption?: string) {
  await assertProjectPermission(actor, projectId, "edit");
  await db.$transaction(async (tx) => {
    await assertOwnedMedia(tx, actor, [key]);
    const count = await tx.projectImage.count({ where: { projectId } });
    if (count >= 12) throw new ValidationError("A project gallery can hold up to 12 images.");
    await tx.projectImage.create({ data: { projectId, key, caption: caption ?? null, position: count } });
  });
}

export async function removeProjectImage(actor: Actor, projectId: string, imageId: string) {
  await assertProjectPermission(actor, projectId, "edit");
  await db.projectImage.deleteMany({ where: { id: imageId, projectId } });
}

// ───────────── Team ─────────────

export async function updateProjectMember(actor: Actor, projectId: string, userId: string, data: { role?: MemberRole | undefined; title?: string | null | undefined }) {
  const actorRole = await assertProjectPermission(actor, projectId, "manageMembers");
  const target = await db.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } });
  if (!target) throw new NotFoundError("Member not found.");
  if (data.role && data.role !== target.role) {
    if (userId === actor.id) throw new ValidationError("You can't change your own role.");
    if (data.role === "OWNER") throw new ValidationError("Use ownership transfer to make someone the owner.");
    if (!canManageMember(actorRole, target.role, data.role)) throw new ForbiddenError();
  } else if (userId !== actor.id && !canManageMember(actorRole, target.role)) {
    throw new ForbiddenError();
  }
  await db.projectMember.update({
    where: { projectId_userId: { projectId, userId } },
    data: { ...(data.role ? { role: data.role } : {}), ...(data.title !== undefined ? { title: data.title } : {}) },
  });
  await audit({ actorId: actor.id, action: "project.member.updated", entityType: "Project", entityId: projectId, metadata: { userId, ...data } });
  // SEC-19: a demoted member's pending invitations they could no longer send are cancelled.
  if (data.role && data.role !== target.role) await cancelUngrantableInvitations(actor.id, { projectId }, userId);
}

export async function removeProjectMember(actor: Actor, projectId: string, userId: string) {
  const target = await db.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } });
  if (!target) throw new NotFoundError("Member not found.");
  if (userId === actor.id) {
    if (target.role === "OWNER") throw new ValidationError("Transfer ownership before leaving the project.");
  } else {
    const actorRole = await assertProjectPermission(actor, projectId, "manageMembers");
    if (!canManageMember(actorRole, target.role)) throw new ForbiddenError();
  }
  await db.projectMember.delete({ where: { projectId_userId: { projectId, userId } } });
  await audit({ actorId: actor.id, action: userId === actor.id ? "project.member.left" : "project.member.removed", entityType: "Project", entityId: projectId, metadata: { userId } });
  await cancelUngrantableInvitations(actor.id, { projectId }, userId);
}

export async function transferProjectOwnership(actor: Actor, projectId: string, newOwnerId: string) {
  await assertProjectPermission(actor, projectId, "owner");
  const { organizationId } = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { organizationId: true } });
  if (organizationId) throw new ValidationError("This project is owned by its organization. Manage owners in the organization.");
  const target = await db.projectMember.findUnique({ where: { projectId_userId: { projectId, userId: newOwnerId } } });
  if (!target || newOwnerId === actor.id) throw new ValidationError("Choose another member of the team.");
  await db.$transaction([
    db.projectMember.update({ where: { projectId_userId: { projectId, userId: newOwnerId } }, data: { role: "OWNER" } }),
    db.projectMember.update({ where: { projectId_userId: { projectId, userId: actor.id } }, data: { role: "ADMIN" } }),
  ]);
  await audit({ actorId: actor.id, action: "project.ownership_transferred", entityType: "Project", entityId: projectId, metadata: { to: newOwnerId } });
  await cancelUngrantableInvitations(actor.id, { projectId }, actor.id);
}

export async function setProjectArchived(actor: Actor, projectId: string, archived: boolean) {
  await assertProjectPermission(actor, projectId, "owner");
  await db.project.update({ where: { id: projectId }, data: { status: archived ? "ARCHIVED" : "ACTIVE" } });
  if (archived) await closeOpenOpportunities({ projectId }, actor.id);
  await audit({ actorId: actor.id, action: archived ? "project.archived" : "project.restored", entityType: "Project", entityId: projectId });
}

/**
 * Complementary projects: public projects whose technologies or team skills cover the
 * skills this project is currently looking for (its open opportunities).
 */
export async function suggestComplementaryProjects(projectId: string, take = 5) {
  const needs = await db.opportunityTag.findMany({
    where: { kind: "SKILL", opportunity: { projectId, status: "OPEN" } },
    select: { tagId: true, tag: { select: { name: true } } },
  });
  const needIds = [...new Set(needs.map((n) => n.tagId))];
  if (needIds.length === 0) return [];
  const existing = await partnershipsFor({ projectId }, ["ACTIVE", "PENDING"]);
  const exclude = new Set([projectId, ...existing.filter((e) => e.other.kind === "project").map((e) => e.other.id)]);
  const candidates = await db.project.findMany({
    where: {
      id: { notIn: [...exclude] },
      status: "ACTIVE",
      visibility: "PUBLIC",
      OR: [
        { tags: { some: { tagId: { in: needIds } } } },
        { members: { some: { user: { status: "ACTIVE", skills: { some: { kind: "SKILL", tagId: { in: needIds } } } } } } },
      ],
    },
    take: 30,
    select: {
      ...projectCardSelect,
      tags: { select: { tagId: true, kind: true, tag: { select: { slug: true, name: true } } } },
      members: { select: { user: { select: { skills: { where: { kind: "SKILL", tagId: { in: needIds } }, select: { tagId: true } } } } } },
    },
  });
  const nameById = new Map(needs.map((n) => [n.tagId, n.tag.name]));
  return candidates
    .map((c) => {
      const covered = new Set<string>();
      for (const t of c.tags) if (needIds.includes(t.tagId)) covered.add(t.tagId);
      for (const m of c.members) for (const s of m.user.skills) covered.add(s.tagId);
      return { project: c, covers: [...covered].flatMap((id) => nameById.get(id) ?? []) };
    })
    .sort((a, b) => b.covers.length - a.covers.length)
    .slice(0, take);
}
