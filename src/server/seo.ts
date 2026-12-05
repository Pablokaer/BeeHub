import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "./db";
import { env } from "./env";
import { publicOpportunityWhere } from "./opportunity-visibility";
import { at } from "@/lib/invariant";

/**
 * Search-engine data (LAUNCH-14): sitemap entries, the anonymous view of a profile for its
 * robots tag, and the public cards drawn into share images.
 *
 * Everything here is what a signed-out crawler may see, whoever asks: the same rules as the
 * pages for an anonymous viewer (profileAccess, canViewProject, canViewOrganization,
 * publicOpportunityWhere), and for people the stricter search opt-out on top. Blocks don't
 * apply: a crawler has no account to block or be blocked by.
 */

/** Whether this deployment may be indexed (SITE_INDEXABLE; false on staging and previews). */
export function siteIndexable(): boolean {
  return env().SITE_INDEXABLE;
}

/** A member a crawler may list: active, no deletion pending, PUBLIC profile, search not opted out. */
export const indexableUserWhere: Prisma.UserWhereInput = {
  status: "ACTIVE",
  deletionScheduledFor: null,
  profile: { visibility: "PUBLIC", searchable: true },
};

/** A project an anonymous visitor can open (canViewProject with no role): public, active, owner org active. */
export const publicProjectWhere: Prisma.ProjectWhereInput = {
  status: "ACTIVE",
  visibility: "PUBLIC",
  OR: [{ organizationId: null }, { organization: { status: "ACTIVE" } }],
};

/** An organization an anonymous visitor can open (canViewOrganization with no role). */
export const publicOrganizationWhere: Prisma.OrganizationWhereInput = { status: "ACTIVE" };

export type SitemapEntry = { path: string; lastModified?: Date | undefined };

/** Google's limit for one sitemap file. */
export const SITEMAP_MAX_URLS = 50_000;
const BATCH = 1_000;

/** Public pages that are not entities. */
const STATIC_PATHS = ["/", "/discover", "/opportunities", "/privacy", "/terms"];

/** Reads `fetch(cursor)` page by page (keyset on id) until it runs dry or `limit` rows are in. */
async function inBatches<T extends { id: string }>(limit: number, fetch: (cursor: string | undefined, take: number) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  while (out.length < limit) {
    const rows = await fetch(cursor, Math.min(BATCH, limit - out.length));
    out.push(...rows);
    if (rows.length < BATCH) break;
    cursor = at(rows, rows.length - 1).id;
  }
  return out;
}

const page = (cursor: string | undefined, take: number) => ({
  take,
  orderBy: { id: "asc" as const },
  ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
});

/**
 * Every page a crawler should know about: the public static pages, then indexable profiles,
 * public projects, organizations and open opportunities, read in batches. Capped at
 * SITEMAP_MAX_URLS; empty when the deployment must not be indexed.
 */
export async function listSitemapEntries(now = new Date()): Promise<SitemapEntry[]> {
  if (!siteIndexable()) return [];
  const entries: SitemapEntry[] = STATIC_PATHS.map((path) => ({ path }));
  const left = () => SITEMAP_MAX_URLS - entries.length;

  const users = await inBatches(left(), (cursor, take) =>
    db.user.findMany({ where: indexableUserWhere, select: { id: true, username: true, profile: { select: { updatedAt: true } } }, ...page(cursor, take) }),
  );
  entries.push(...users.map((u) => ({ path: `/u/${encodeURIComponent(u.username)}`, lastModified: u.profile?.updatedAt })));

  const projects = await inBatches(left(), (cursor, take) =>
    db.project.findMany({ where: publicProjectWhere, select: { id: true, slug: true, updatedAt: true }, ...page(cursor, take) }),
  );
  entries.push(...projects.map((p) => ({ path: `/p/${encodeURIComponent(p.slug)}`, lastModified: p.updatedAt })));

  const orgs = await inBatches(left(), (cursor, take) =>
    db.organization.findMany({ where: publicOrganizationWhere, select: { id: true, slug: true, updatedAt: true }, ...page(cursor, take) }),
  );
  entries.push(...orgs.map((o) => ({ path: `/o/${encodeURIComponent(o.slug)}`, lastModified: o.updatedAt })));

  const opportunities = await inBatches(left(), (cursor, take) =>
    db.opportunity.findMany({ where: publicOpportunityWhere(now), select: { id: true, updatedAt: true }, ...page(cursor, take) }),
  );
  entries.push(...opportunities.map((o) => ({ path: `/opportunities/${o.id}`, lastModified: o.updatedAt })));

  return entries;
}

/**
 * A profile as a crawler sees it. `visible` is false for missing, inactive and members-only
 * profiles (no name or headline then); `indexable` also needs the search opt-in and no pending
 * deletion.
 */
export async function getProfileSeo(username: string) {
  const user = await db.user.findUnique({
    where: { username },
    select: {
      username: true, status: true, deletionScheduledFor: true,
      profile: { select: { visibility: true, searchable: true, displayName: true, headline: true } },
    },
  });
  if (!user || user.status !== "ACTIVE" || user.profile?.visibility !== "PUBLIC") return { visible: false as const, indexable: false };
  return {
    visible: true as const,
    indexable: user.profile.searchable && !user.deletionScheduledFor,
    username: user.username,
    displayName: user.profile.displayName,
    headline: user.profile.headline,
  };
}

/** What a project's share image shows, or null unless an anonymous visitor could open the project. */
export async function getPublicProjectCard(slug: string) {
  return db.project.findFirst({
    where: { slug, ...publicProjectWhere },
    select: { name: true, summary: true, stage: true, category: true, organization: { select: { name: true } } },
  });
}

/** What an opportunity's share image shows, or null unless it is publicly listed (open, owner public). */
export async function getPublicOpportunityCard(id: string) {
  return db.opportunity.findFirst({
    where: { id, ...publicOpportunityWhere() },
    // The owning project or organization, never the person: a personal opportunity's creator may be members-only.
    select: {
      title: true, collaborationType: true, workMode: true, location: true, isPaid: true,
      project: { select: { name: true } },
      organization: { select: { name: true } },
    },
  });
}
