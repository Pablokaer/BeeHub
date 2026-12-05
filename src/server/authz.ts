import "server-only";
import type { MemberRole } from "@/generated/prisma/enums";
import { db, type Tx } from "./db";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { hasStaffAccess, type Actor } from "./auth/types";

/**
 * Centralized authorization. Every service mutation goes through these checks, so
 * permissions are enforced on the server regardless of what the UI shows.
 */

const RANK: Record<MemberRole, number> = { MEMBER: 1, EDITOR: 2, ADMIN: 3, OWNER: 4 };

export type ProjectPermission =
  | "view"
  | "edit" // details, tags, gallery
  | "publish" // posts as the project, opportunities, applications review
  | "manageMembers" // invite/remove/change roles (below own rank)
  | "managePartnerships"
  | "owner"; // delete, transfer ownership

export type OrgPermission = "view" | "edit" | "publish" | "manageMembers" | "managePartnerships" | "owner";

const PROJECT_MIN: Record<ProjectPermission, MemberRole> = {
  view: "MEMBER",
  edit: "EDITOR",
  publish: "EDITOR",
  manageMembers: "ADMIN",
  managePartnerships: "ADMIN",
  owner: "OWNER",
};
const ORG_MIN: Record<OrgPermission, MemberRole> = PROJECT_MIN;

export function hasRank(role: MemberRole | null | undefined, min: MemberRole) {
  return !!role && RANK[role] >= RANK[min];
}

export function maxRole(a: MemberRole | null, b: MemberRole | null): MemberRole | null {
  if (!a) return b;
  if (!b) return a;
  return RANK[a] >= RANK[b] ? a : b;
}

export async function getOrgRole(userId: string | null | undefined, organizationId: string, tx: Tx = db): Promise<MemberRole | null> {
  if (!userId) return null;
  const m = await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId } }, select: { role: true } });
  return m?.role ?? null;
}

/** Project role an org role delegates on the org's projects. The organization owns them. */
const ORG_DELEGATION: Record<MemberRole, MemberRole | null> = { OWNER: "OWNER", ADMIN: "OWNER", EDITOR: "EDITOR", MEMBER: null };

/**
 * Effective project role: direct membership, or delegated from the owning organization.
 * An organization owns its projects: org OWNER/ADMIN act as project OWNER, and org
 * projects carry no direct OWNER (see createProject / updateProject).
 */
export async function getProjectRole(userId: string | null | undefined, projectId: string, tx: Tx = db): Promise<MemberRole | null> {
  if (!userId) return null;
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: {
      organizationId: true,
      members: { where: { userId }, select: { role: true } },
    },
  });
  if (!project) return null;
  const direct = project.members[0]?.role ?? null;
  let delegated: MemberRole | null = null;
  if (project.organizationId) {
    const orgRole = await getOrgRole(userId, project.organizationId, tx);
    delegated = orgRole ? ORG_DELEGATION[orgRole] : null;
  }
  return maxRole(direct, delegated);
}

/** Users whose effective project role (direct or delegated from the org) is one of `roles`. */
export async function projectRoleHolders(projectId: string, roles: MemberRole[], tx: Tx = db): Promise<string[]> {
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: { organizationId: true, members: { where: { role: { in: roles } }, select: { userId: true } } },
  });
  if (!project) return [];
  const ids = project.members.map((m) => m.userId);
  if (project.organizationId) {
    const orgRoles = (Object.keys(ORG_DELEGATION) as MemberRole[]).filter((r) => {
      const d = ORG_DELEGATION[r];
      return d !== null && roles.includes(d);
    });
    const rows = await tx.organizationMember.findMany({ where: { organizationId: project.organizationId, role: { in: orgRoles } }, select: { userId: true } });
    ids.push(...rows.map((r) => r.userId));
  }
  return [...new Set(ids)];
}

/** The viewer's role: null for "view" (public access needs none), always set for every other permission. */
export async function assertProjectPermission(actor: Actor, projectId: string, perm: "view", tx?: Tx): Promise<MemberRole | null>;
export async function assertProjectPermission(actor: Actor, projectId: string, perm: Exclude<ProjectPermission, "view">, tx?: Tx): Promise<MemberRole>;
export async function assertProjectPermission(actor: Actor, projectId: string, perm: ProjectPermission, tx?: Tx): Promise<MemberRole | null>;
export async function assertProjectPermission(actor: Actor, projectId: string, perm: ProjectPermission, tx: Tx = db): Promise<MemberRole | null> {
  const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, status: true, visibility: true } });
  if (!project || project.status === "REMOVED") throw new NotFoundError("Project not found.");
  const role = await getProjectRole(actor.id, projectId, tx);
  if (perm === "view") {
    if (project.visibility === "PUBLIC" || role || hasStaffAccess(actor)) return role;
    throw new NotFoundError("Project not found.");
  }
  if (!hasRank(role, PROJECT_MIN[perm])) {
    if (!role && project.visibility === "PRIVATE") throw new NotFoundError("Project not found.");
    throw new ForbiddenError();
  }
  if (!role) throw new ForbiddenError();
  return role;
}

/** The viewer's role: null for "view" (public access needs none), always set for every other permission. */
export async function assertOrgPermission(actor: Actor, organizationId: string, perm: "view", tx?: Tx): Promise<MemberRole | null>;
export async function assertOrgPermission(actor: Actor, organizationId: string, perm: Exclude<OrgPermission, "view">, tx?: Tx): Promise<MemberRole>;
export async function assertOrgPermission(actor: Actor, organizationId: string, perm: OrgPermission, tx?: Tx): Promise<MemberRole | null>;
export async function assertOrgPermission(actor: Actor, organizationId: string, perm: OrgPermission, tx: Tx = db): Promise<MemberRole | null> {
  const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { id: true, status: true } });
  if (!org || org.status === "REMOVED") throw new NotFoundError("Organization not found.");
  const role = await getOrgRole(actor.id, organizationId, tx);
  if (perm === "view") return role;
  if (!hasRank(role, ORG_MIN[perm]) || !role) throw new ForbiddenError();
  return role;
}

/**
 * Like assertOrgPermission, but also rejects ARCHIVED organizations. Use it where the
 * organization would gain something new (a project, an application sent on its behalf);
 * managing an archived organization (editing, restoring it) still uses assertOrgPermission.
 */
export async function assertActiveOrgPermission(actor: Actor, organizationId: string, perm: OrgPermission, tx: Tx = db) {
  const role = await assertOrgPermission(actor, organizationId, perm, tx);
  const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { status: true } });
  if (org.status !== "ACTIVE") throw new ValidationError("That organization is archived.");
  return role;
}

/** Whether `actor` may change a member with `targetRole` to `newRole`. */
export function canManageMember(actorRole: MemberRole, targetRole: MemberRole, newRole?: MemberRole) {
  if (actorRole === "OWNER") return true;
  if (!hasRank(actorRole, "ADMIN")) return false;
  // Admins manage editors and members, and cannot grant admin/owner.
  if (RANK[targetRole] >= RANK[actorRole]) return false;
  if (newRole && RANK[newRole] >= RANK[actorRole]) return false;
  return true;
}

export type ActingAs =
  | { kind: "user" }
  | { kind: "org"; organizationId: string }
  | { kind: "project"; projectId: string };

/** Parses "user" | "org:<id>" | "project:<id>" and checks the actor may publish as that entity. */
export async function resolveActingAs(actor: Actor, raw: string | undefined, tx: Tx = db): Promise<ActingAs> {
  if (!raw || raw === "user") return { kind: "user" };
  const [kind, id] = raw.split(":");
  if (kind === "org" && id) {
    const org = await tx.organization.findUnique({ where: { id }, select: { status: true } });
    if (!org || org.status !== "ACTIVE") throw new ValidationError("That organization is not available.");
    await assertOrgPermission(actor, id, "publish", tx);
    return { kind: "org", organizationId: id };
  }
  if (kind === "project" && id) {
    const project = await tx.project.findUnique({ where: { id }, select: { status: true } });
    if (!project || project.status !== "ACTIVE") throw new ValidationError("That project is not available.");
    await assertProjectPermission(actor, id, "publish", tx);
    return { kind: "project", projectId: id };
  }
  throw new ValidationError("Invalid identity.");
}

/** Entities (orgs, projects) the actor may publish as — used to build "post as" pickers. */
export async function listPublishIdentities(userId: string) {
  const [orgs, projects] = await Promise.all([
    db.organizationMember.findMany({
      where: { userId, role: { in: ["OWNER", "ADMIN", "EDITOR"] }, organization: { status: "ACTIVE" } },
      select: { organization: { select: { id: true, name: true, slug: true, logoKey: true } } },
    }),
    db.projectMember.findMany({
      where: { userId, role: { in: ["OWNER", "ADMIN", "EDITOR"] }, project: { status: "ACTIVE" } },
      select: { project: { select: { id: true, name: true, slug: true, logoKey: true } } },
    }),
  ]);
  return {
    orgs: orgs.map((o) => o.organization),
    projects: projects.map((p) => p.project),
  };
}

/** True when either user has blocked the other. */
export async function isBlockedEitherWay(a: string, b: string, tx: Tx = db) {
  if (a === b) return false;
  const n = await tx.block.count({
    where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
  });
  return n > 0;
}

/** True when `userId` and any of `others` have blocked each other (either direction). One query. */
export async function isBlockedWithAny(userId: string, others: string[], tx: Tx = db) {
  const ids = [...new Set(others)].filter((id) => id !== userId);
  if (ids.length === 0) return false;
  const row = await tx.block.findFirst({
    where: { OR: [{ blockerId: userId, blockedId: { in: ids } }, { blockerId: { in: ids }, blockedId: userId }] },
    select: { blockerId: true },
  });
  return !!row;
}

export async function blockedUserIds(userId: string): Promise<string[]> {
  const rows = await db.block.findMany({
    where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
    select: { blockerId: true, blockedId: true },
  });
  return [...new Set(rows.map((r) => (r.blockerId === userId ? r.blockedId : r.blockerId)))];
}
