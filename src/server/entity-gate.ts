import "server-only";
import { db } from "./db";
import { getOrgRole, getProjectRole } from "./authz";
import { viewerFromSessionToken } from "./auth/service";
import type { Viewer } from "./auth/types";
import { profileAccess } from "./profiles";
import { canViewProject } from "./projects";
import { canViewOrganization } from "./organizations";
import { viewablePostWhere } from "./posts";
import { isOpportunityVisibleToOutsider, isOpportunityVisibleToTeam, canManageOpportunity } from "./opportunities";
import { getTagBySlug } from "./tags";
import { hasStaffAccess } from "./auth/types";

/**
 * 404 gate for entity pages (REL-05).
 *
 * With Cache Components the prerendered shell (and its 200 status) is sent before a page's
 * request-time `notFound()` runs, so a missing entity would render the not-found UI under a
 * 200. Proxy runs before rendering, so it asks this module whether the entity exists and is
 * visible to the viewer, and answers 404 when it isn't. The rules are the pages' own
 * (profileAccess, canViewProject, ...), so private entities stay indistinguishable from
 * missing ones. Pages keep their own `notFound()` as the source of truth.
 */

export type GatedEntity =
  | { kind: "user"; username: string; connections: boolean }
  | { kind: "project"; slug: string }
  | { kind: "organization"; slug: string }
  | { kind: "post"; id: string }
  | { kind: "opportunity"; id: string }
  | { kind: "tag"; slug: string };

/** Static siblings of /opportunities/[id]; they are not opportunity ids. */
const OPPORTUNITY_STATIC = new Set(["new", "manage"]);

/** The entity a pathname shows, or null for paths the gate leaves alone. */
export function gatedEntityFor(pathname: string): GatedEntity | null {
  const m = /^\/(u|p|o|posts|opportunities|tags)\/([^/]+)(\/connections)?\/?$/.exec(pathname);
  if (!m) return null;
  const [, section, raw = "", connections] = m;
  let key: string;
  try {
    key = decodeURIComponent(raw);
  } catch {
    return null; // Malformed escapes: let the page handle it.
  }
  if (connections && section !== "u") return null;
  switch (section) {
    case "u":
      return { kind: "user", username: key, connections: !!connections };
    case "p":
      return { kind: "project", slug: key };
    case "o":
      return { kind: "organization", slug: key };
    case "posts":
      return { kind: "post", id: key };
    case "opportunities":
      return OPPORTUNITY_STATIC.has(key) ? null : { kind: "opportunity", id: key };
    case "tags":
      return { kind: "tag", slug: key };
  }
  return null;
}

/** Same guard as getViewer: absurd tokens are not looked up. */
async function viewerFor(sessionToken: string | null | undefined): Promise<Viewer | null> {
  if (!sessionToken || sessionToken.length > 100) return null;
  return viewerFromSessionToken(sessionToken);
}

/** Whether the viewer behind `sessionToken` may open the entity's page. */
export async function isEntityVisible(entity: GatedEntity, sessionToken: string | null | undefined): Promise<boolean> {
  const viewer = await viewerFor(sessionToken);
  switch (entity.kind) {
    case "user": {
      const user = await db.user.findUnique({
        where: { username: entity.username },
        select: { id: true, status: true, profile: { select: { visibility: true } } },
      });
      const access = await profileAccess(viewer, user);
      // A members-only profile seen signed out shows a "sign in" card, but its connections are hidden.
      return access === "full" || (access === "restricted" && !entity.connections);
    }
    case "project": {
      const project = await db.project.findUnique({ where: { slug: entity.slug }, select: { id: true, visibility: true, status: true } });
      if (!project) return false;
      return canViewProject(viewer, project, await getProjectRole(viewer?.id, project.id));
    }
    case "organization": {
      const org = await db.organization.findUnique({ where: { slug: entity.slug }, select: { id: true, status: true } });
      if (!org) return false;
      return canViewOrganization(viewer, org, await getOrgRole(viewer?.id, org.id));
    }
    case "post":
      return !!(await db.post.findFirst({ where: await viewablePostWhere(viewer, entity.id), select: { id: true } }));
    case "opportunity": {
      const o = await db.opportunity.findUnique({
        where: { id: entity.id },
        select: {
          id: true, status: true, projectId: true, organizationId: true, createdById: true,
          project: { select: { visibility: true, status: true } },
          organization: { select: { status: true } },
          createdBy: { select: { status: true } },
        },
      });
      if (!o || o.status === "REMOVED") return false;
      if (hasStaffAccess(viewer) || (await canManageOpportunity(viewer, o)) || (await isOpportunityVisibleToTeam(viewer, o))) return true;
      return isOpportunityVisibleToOutsider(viewer, o);
    }
    case "tag":
      return !!(await getTagBySlug(entity.slug));
  }
}
