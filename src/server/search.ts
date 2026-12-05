import "server-only";
import { isPositionId, positionIdsMatchingText } from "@/lib/positions";
import { Prisma } from "@/generated/prisma/client";
import type {
  Availability,
  CollaborationType,
  ExperienceLevel,
  OpportunityCategory,
  OrgSize,
  OrgType,
  ProjectCategory,
  ProjectStage,
  WorkMode,
} from "@/generated/prisma/enums";
import { PAGE_SIZE } from "@/lib/constants";
import { cursorOrderBy, decodeCursor, encodeCursor, seekWhere, type CursorSort, type CursorValue } from "@/lib/cursor";
import { tagSlug } from "@/lib/tags";
import { scoreMatch, type MatchResult } from "@/lib/matching-engine";
import { db } from "./db";
import { matchScoreContext, requestMatchScoreFill } from "./match-scores";
import { toOpportunity } from "./matching";
import { blockedUserIds } from "./authz";
import { publicOpportunityWhere } from "./opportunity-visibility";
import { hydratePostIds, visiblePostSql } from "./posts";
import { opportunityCardSelect, orgCardSelect, projectCardSelect, userCardSelect } from "./selects";
import { redactPeople } from "./person-visibility";
import type { Viewer } from "./auth/types";

/**
 * Discovery search across people, projects, organizations, opportunities and posts.
 * Free text is split into terms; every term must match a name/description field or a
 * tag (AND of ORs). Text columns are backed by pg_trgm GIN indexes, so ILIKE stays fast.
 * Posts and people are the exception: they use full-text "searchVector" columns (see searchPosts and
 * searchPeople).
 * Private data (hidden profiles, private projects, hidden locations) is filtered here;
 * members-only people that still appear (opportunity creators, post authors) are
 * redacted for signed-out viewers by `redactPeople`.
 */

export function terms(q: string | undefined) {
  if (!q) return [];
  return q
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[%_\\]/g, "").trim())
    .filter((t) => t.length >= 2)
    .slice(0, 6);
}

const tagMatch = (t: string) => ({ tag: { OR: [{ name: { contains: t, mode: "insensitive" as const } }, { slug: { startsWith: tagSlug(t) || t.toLowerCase() } }] } });

function slugs(list: string[] | undefined) {
  return [...new Set((list ?? []).map(tagSlug).filter(Boolean))];
}

/**
 * One page of results. There is no exact total: a COUNT(*) over the same filters costs as
 * much as the search itself, so each query reads one extra row to learn whether a next page exists.
 */
export type Page<T> = {
  items: T[];
  /** 1-based page number, for the result-count label. */
  page: number;
  hasMore: boolean;
  /** The cursor of the next page (null on the last). */
  nextCursor?: string | null;
};

function pageOf<T>(rows: T[], page: number): Page<T> {
  return { items: rows.slice(0, PAGE_SIZE), page, hasMore: rows.length > PAGE_SIZE };
}

// Every keyset sort ends with `id` so rows sharing a timestamp or name still have one fixed order.
const id = (dir: "asc" | "desc") => ({ field: "id", dir, type: "string" }) as const;
export const SORTS = {
  projectRecent: { tag: "project:recent", keys: [{ field: "updatedAt", dir: "desc", type: "date" }, id("desc")] },
  projectNew: { tag: "project:new", keys: [{ field: "createdAt", dir: "desc", type: "date" }, id("desc")] },
  projectName: { tag: "project:name", keys: [{ field: "name", dir: "asc", type: "string" }, id("asc")] },
  orgRecent: { tag: "org:recent", keys: [{ field: "updatedAt", dir: "desc", type: "date" }, id("desc")] },
  // publishedAt is nullable; DESC NULLS FIRST is Postgres' default for DESC and lets the (status, publishedAt) index serve it.
  opportunityRecent: { tag: "opportunity:recent", keys: [{ field: "publishedAt", dir: "desc", type: "date", nulls: "first" }, id("desc")] },
  opportunityDeadline: {
    tag: "opportunity:deadline",
    keys: [{ field: "deadline", dir: "asc", type: "date", nulls: "last" }, { field: "publishedAt", dir: "desc", type: "date", nulls: "first" }, id("desc")],
  },
  postNew: { tag: "post:new", keys: [{ field: "createdAt", dir: "desc", type: "date" }, id("desc")] },
  // Precomputed scores (src/server/match-scores.ts); ties fall back to the most recently published.
  // Rows carry the score, the opportunity's publishedAt and its id.
  opportunityMatch: {
    tag: "opportunity:match",
    keys: [{ field: "score", dir: "desc", type: "int" }, { field: "publishedAt", dir: "desc", type: "date", nulls: "last" }, id("desc")],
  },
  // People rows carry the profile's updatedAt and the user id (Profile."userId" = User.id).
  personRecent: { tag: "person:recent", keys: [{ field: "updatedAt", dir: "desc", type: "date" }, id("desc")] },
} satisfies Record<string, CursorSort>;

/**
 * Keyset page: seek past the cursor's row, read PAGE_SIZE + 1 rows in the sort's order, and mint
 * the next cursor from the last row shown. A missing, malformed or foreign cursor means page 1.
 */
async function keysetPage<T extends Record<string, unknown>>(
  sort: CursorSort,
  cursor: string | undefined,
  run: (q: { seek: Record<string, unknown> | undefined; orderBy: Record<string, unknown>[]; take: number }) => Promise<T[]>,
): Promise<Page<T> & { nextCursor: string | null }> {
  const at = decodeCursor(sort, cursor);
  const page = at?.page ?? 1;
  const rows = await run({ seek: at ? seekWhere(sort, at.values) : undefined, orderBy: cursorOrderBy(sort), take: PAGE_SIZE + 1 });
  return keysetResult(sort, rows, page);
}

/**
 * For raw SQL listings: the page a cursor leads to and the key values to seek past (null on page 1).
 * The caller seeks with a row comparison, which matches the sort only when every key has one direction
 * and no nulls (true of the raw-SQL sorts: people and posts).
 */
function keysetStart(sort: CursorSort, cursor: string | undefined): { page: number; after: CursorValue[] | null } {
  const at = decodeCursor(sort, cursor);
  return { page: at?.page ?? 1, after: at?.values ?? null };
}

/** PAGE_SIZE + 1 rows in the sort's order → one page and the cursor of the next. */
function keysetResult<T extends Record<string, unknown>>(sort: CursorSort, rows: T[], page: number): Page<T> & { nextCursor: string | null } {
  const { items, hasMore } = pageOf(rows, page);
  const last = items[items.length - 1];
  return { items, page, hasMore, nextCursor: hasMore && last ? encodeCursor(sort, page + 1, last) : null };
}

function withSeek<W>(and: W[], seek: Record<string, unknown> | undefined): { AND: W[] } {
  return { AND: seek ? [...and, seek as W] : and };
}

// ───────────── People ─────────────

export type PeopleFilters = {
  q?: string | undefined;
  skills?: string[] | undefined;
  interests?: string[] | undefined;
  location?: string | undefined;
  availability?: Availability[] | undefined;
  experience?: ExperienceLevel[] | undefined;
  language?: string | undefined;
  /** Opaque keyset cursor from a previous page's `nextCursor`. */
  cursor?: string | undefined;
};

/** `%text%` for ILIKE, with the pattern characters escaped (Prisma's `contains` does the same). */
const likeContains = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/**
 * Members matching free text and filters, most recently updated profile first. Free text is matched
 * against the GIN-indexed Profile."searchVector" (username, display name, skill and interest tags,
 * headline, bio) with prefix words (search_prefix_query in the profile_search_vector migration; words
 * are split the same way for any database locale, so "João" stays one word, see the
 * people_search_unicode_words migration). Filters
 * and privacy rules apply to the same Profile ⋈ User row, so the whole search is one join.
 * Prisma cannot express it, so the page of ids comes from raw SQL and the cards are loaded by id.
 */
export async function searchPeople(viewer: Viewer | null, f: PeopleFilters) {
  const { page, after } = keysetStart(SORTS.personRecent, f.cursor);
  const blocked = viewer ? await blockedUserIds(viewer.id) : [];
  const and: Prisma.Sql[] = [
    Prisma.sql`u.status = 'ACTIVE'`,
    Prisma.sql`pr.searchable`,
    // Members-only profiles are hidden from signed-out visitors.
    ...(viewer ? [] : [Prisma.sql`pr.visibility = 'PUBLIC'`]),
  ];
  if (blocked.length) and.push(Prisma.sql`u.id <> ALL(${blocked})`);
  // Every word must prefix-match a word of the document ("pab" finds "pablo", "next-js" finds "Next.js").
  // A single word of 3+ characters also finds usernames containing it anywhere ("silva" finds "jsilva"),
  // through the User_username_trgm index. A UNION of the two indexed lookups, because an OR across
  // the two tables would scan every profile.
  const words = terms(f.q);
  const docMatch = Prisma.sql`SELECT "userId" FROM "Profile" WHERE "searchVector" @@ search_prefix_query(${words.join(" ")})`;
  const single = words.length === 1 ? words[0] : undefined;
  if (single && single.length >= 3) {
    and.push(Prisma.sql`pr."userId" IN (${docMatch} UNION SELECT id FROM "User" WHERE username::text ILIKE ${likeContains(single)})`);
  } else if (words.length) {
    and.push(Prisma.sql`pr."searchVector" @@ search_prefix_query(${words.join(" ")})`);
  }
  const tagged = (kind: "SKILL" | "INTEREST", slug: string) =>
    Prisma.sql`EXISTS (SELECT 1 FROM "UserTag" ut JOIN "Tag" t ON t.id = ut."tagId" WHERE ut."userId" = u.id AND ut.kind = ${kind}::"UserTagKind" AND t.slug = ${slug})`;
  for (const s of slugs(f.skills)) and.push(tagged("SKILL", s));
  for (const s of slugs(f.interests)) and.push(tagged("INTEREST", s));
  // A hidden location can't be used to find someone.
  if (f.location?.trim()) and.push(Prisma.sql`pr."showLocation" AND pr.location ILIKE ${likeContains(f.location.trim())}`);
  if (f.availability?.length) and.push(Prisma.sql`pr.availability::text[] && ${f.availability}::text[]`);
  if (f.experience?.length) and.push(Prisma.sql`pr."experienceLevel"::text = ANY(${f.experience}::text[])`);
  if (f.language?.trim()) and.push(Prisma.sql`${f.language.trim()} = ANY(pr.languages)`);
  if (after) and.push(Prisma.sql`(pr."updatedAt", pr."userId") < (${after[0]}, ${after[1]})`);
  const where = Prisma.join(and, " AND ");
  const rows = await db.$queryRaw<{ id: string; updatedAt: Date }[]>`
    SELECT u.id, pr."updatedAt" FROM "Profile" pr JOIN "User" u ON u.id = pr."userId" WHERE ${where}
    ORDER BY pr."updatedAt" DESC, pr."userId" DESC
    LIMIT ${PAGE_SIZE + 1}`;
  // Load cards only for the visible page, not the look-ahead row.
  const { items, hasMore, nextCursor } = keysetResult(SORTS.personRecent, rows, page);
  const ids = items.map((r) => r.id);
  const users = ids.length
    ? await db.user.findMany({
        where: { id: { in: ids } },
        select: { ...userCardSelect, skills: { where: { kind: "SKILL" }, take: 6, select: { tag: { select: { slug: true, name: true } } } } },
      })
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  return { items: redactPeople(viewer, ids.flatMap((id) => byId.get(id) ?? [])), page, hasMore, nextCursor };
}

// ───────────── Projects ─────────────

export type ProjectFilters = {
  q?: string | undefined;
  category?: ProjectCategory[] | undefined;
  stage?: ProjectStage[] | undefined;
  tech?: string[] | undefined;
  tags?: string[] | undefined;
  lookingFor?: string[] | undefined; // skills requested by the project's open opportunities
  collaborationType?: CollaborationType[] | undefined;
  openOpportunities?: boolean | undefined;
  beginnerFriendly?: boolean | undefined;
  openSource?: boolean | undefined;
  sort?: "recent" | "new" | "name" | undefined;
  /** Opaque keyset cursor from a previous page's `nextCursor`. */
  cursor?: string | undefined;
};

export async function searchProjects(viewer: Viewer | null, f: ProjectFilters) {
  const openOpp = publicOpportunityWhere();
  const and: Prisma.ProjectWhereInput[] = [{ status: "ACTIVE", visibility: "PUBLIC" }];
  for (const t of terms(f.q)) {
    and.push({
      OR: [
        { name: { contains: t, mode: "insensitive" } },
        { summary: { contains: t, mode: "insensitive" } },
        { description: { contains: t, mode: "insensitive" } },
        { tags: { some: tagMatch(t) } },
      ],
    });
  }
  if (f.category?.length) and.push({ category: { in: f.category } });
  if (f.stage?.length) and.push({ stage: { in: f.stage } });
  for (const s of slugs(f.tech)) and.push({ tags: { some: { kind: "TECH", tag: { slug: s } } } });
  for (const s of slugs(f.tags)) and.push({ tags: { some: { tag: { slug: s } } } });
  const looking = slugs(f.lookingFor);
  if (looking.length) and.push({ opportunities: { some: { ...openOpp, tags: { some: { kind: "SKILL", tag: { slug: { in: looking } } } } } } });
  if (f.collaborationType?.length) and.push({ opportunities: { some: { ...openOpp, collaborationType: { in: f.collaborationType } } } });
  if (f.openOpportunities) and.push({ opportunities: { some: openOpp } });
  if (f.beginnerFriendly) and.push({ OR: [{ acceptsBeginners: true }, { opportunities: { some: { ...openOpp, experienceLevel: { in: ["BEGINNER", "JUNIOR"] } } } }] });
  if (f.openSource) and.push({ isOpenSource: true });
  const sort = f.sort === "new" ? SORTS.projectNew : f.sort === "name" ? SORTS.projectName : SORTS.projectRecent;
  return keysetPage(sort, f.cursor, ({ seek, orderBy, take }) =>
    db.project.findMany({
      where: withSeek(and, seek),
      orderBy: orderBy as Prisma.ProjectOrderByWithRelationInput[],
      take,
      select: {
        ...projectCardSelect,
        createdAt: true,
        opportunities: { where: openOpp, take: 3, orderBy: { publishedAt: "desc" }, select: { id: true, title: true } },
      },
    }),
  );
}

// ───────────── Organizations ─────────────

export type OrgFilters = { q?: string | undefined; type?: OrgType[] | undefined; size?: OrgSize[] | undefined; industry?: string | undefined; location?: string | undefined; tags?: string[] | undefined; cursor?: string | undefined };

export async function searchOrganizations(f: OrgFilters) {
  const and: Prisma.OrganizationWhereInput[] = [{ status: "ACTIVE" }];
  for (const t of terms(f.q)) {
    and.push({
      OR: [
        { name: { contains: t, mode: "insensitive" } },
        { tagline: { contains: t, mode: "insensitive" } },
        { description: { contains: t, mode: "insensitive" } },
        { industry: { contains: t, mode: "insensitive" } },
        { tags: { some: tagMatch(t) } },
      ],
    });
  }
  if (f.type?.length) and.push({ type: { in: f.type } });
  if (f.size?.length) and.push({ size: { in: f.size } });
  if (f.industry) and.push({ industry: { contains: f.industry.trim(), mode: "insensitive" } });
  if (f.location) and.push({ location: { contains: f.location.trim(), mode: "insensitive" } });
  for (const s of slugs(f.tags)) and.push({ tags: { some: { tag: { slug: s } } } });
  return keysetPage(SORTS.orgRecent, f.cursor, ({ seek, orderBy, take }) =>
    db.organization.findMany({ where: withSeek(and, seek), orderBy: orderBy as Prisma.OrganizationOrderByWithRelationInput[], take, select: { ...orgCardSelect, updatedAt: true } }),
  );
}

// ───────────── Opportunities ─────────────

export type OpportunityFilters = {
  q?: string | undefined;
  /** Position ids from the catalog (any of). Unknown ids are ignored. */
  position?: string[] | undefined;
  skills?: string[] | undefined;
  tags?: string[] | undefined;
  category?: OpportunityCategory[] | undefined;
  collaborationType?: CollaborationType[] | undefined;
  workMode?: WorkMode[] | undefined;
  experience?: ExperienceLevel[] | undefined;
  paid?: boolean | undefined;
  owner?: "project" | "org" | "person" | undefined;
  location?: string | undefined;
  sort?: "recent" | "deadline" | "match" | undefined;
  /** Opaque keyset cursor from a previous page's `nextCursor`. */
  cursor?: string | undefined;
};

export async function searchOpportunities(viewer: Viewer | null, f: OpportunityFilters) {
  const blocked = viewer ? await blockedUserIds(viewer.id) : [];
  const and: Prisma.OpportunityWhereInput[] = [publicOpportunityWhere()];
  if (blocked.length) and.push({ OR: [{ createdById: null }, { createdById: { notIn: blocked } }] });
  for (const t of terms(f.q)) {
    and.push({
      OR: [
        { title: { contains: t, mode: "insensitive" } },
        { description: { contains: t, mode: "insensitive" } },
        { tags: { some: tagMatch(t) } },
        ...(positionIdsMatchingText(t).length ? [{ position: { in: positionIdsMatchingText(t) } }] : []),
        { project: { name: { contains: t, mode: "insensitive" } } },
        { organization: { name: { contains: t, mode: "insensitive" } } },
      ],
    });
  }
  const skillSlugs = slugs(f.skills);
  if (skillSlugs.length) and.push({ tags: { some: { kind: "SKILL", tag: { slug: { in: skillSlugs } } } } });
  for (const s of slugs(f.tags)) and.push({ tags: { some: { tag: { slug: s } } } });
  if (f.category?.length) and.push({ category: { in: f.category } });
  const positions = (f.position ?? []).filter(isPositionId);
  if (positions.length) and.push({ position: { in: positions } });
  if (f.collaborationType?.length) and.push({ collaborationType: { in: f.collaborationType } });
  if (f.workMode?.length) and.push({ workMode: { in: f.workMode } });
  if (f.experience?.length) and.push({ OR: [{ experienceLevel: { in: f.experience } }, { experienceLevel: null }] });
  if (f.paid === true) and.push({ isPaid: true });
  if (f.paid === false) and.push({ isPaid: false });
  if (f.owner === "project") and.push({ projectId: { not: null } });
  if (f.owner === "org") and.push({ organizationId: { not: null } });
  if (f.owner === "person") and.push({ projectId: null, organizationId: null });
  if (f.location) and.push({ location: { contains: f.location.trim(), mode: "insensitive" } });
  const select = { ...opportunityCardSelect, description: true, duration: true, commitment: true, tags: { select: { kind: true, tag: { select: { slug: true, name: true } } } } } as const;

  if (f.sort === "match" && viewer) {
    const where = { AND: and };
    const ctx = await matchScoreContext(viewer.id);
    // Scores are precomputed per member by a background job (src/server/match-scores.ts): queue a fill
    // when some are missing, and meanwhile order and paginate the current ones in SQL.
    const scoring = ctx ? await requestMatchScoreFill(viewer.id, ctx.stamp, where) : false;
    const at = decodeCursor(SORTS.opportunityMatch, f.cursor);
    const page = at?.page ?? 1;
    const rows = await db.opportunityMatchScore.findMany({
      where: {
        AND: [{ userId: viewer.id, stamp: ctx?.stamp ?? "", opportunity: where }, ...(at ? [matchSeek(seekWhere(SORTS.opportunityMatch, at.values))] : [])],
      },
      orderBy: [{ score: "desc" }, { opportunity: { publishedAt: { sort: "desc", nulls: "last" } } }, { opportunityId: "desc" }],
      take: PAGE_SIZE + 1,
      select: { score: true, opportunity: { select } },
    });
    const r = keysetResult(SORTS.opportunityMatch, rows.map(({ score, opportunity }) => ({ ...opportunity, score })), page);
    // Only the page is re-scored, for the reasons shown on each card.
    const items = r.items.map(({ score: _score, ...o }) => ({ ...o, match: ctx ? (scoreMatch(ctx.person, toOpportunity(o)) as MatchResult | null) : null }));
    return { ...r, items: redactPeople(viewer, items), scoring };
  }

  const sort = f.sort === "deadline" ? SORTS.opportunityDeadline : SORTS.opportunityRecent;
  const r = await keysetPage(sort, f.cursor, ({ seek, orderBy, take }) =>
    db.opportunity.findMany({ where: withSeek(and, seek), orderBy: orderBy as Prisma.OpportunityOrderByWithRelationInput[], take, select }),
  );
  return { ...r, items: redactPeople(viewer, r.items.map((o) => ({ ...o, match: null as MatchResult | null }))), scoring: false };
}

/**
 * The match sort's seek predicate (written by seekWhere for rows of { score, publishedAt, id }) on
 * OpportunityMatchScore, whose publishedAt lives on the opportunity and whose id is "opportunityId".
 */
function matchSeek(seek: Record<string, unknown>): Prisma.OpportunityMatchScoreWhereInput {
  const map = (w: unknown): unknown => {
    if (Array.isArray(w)) return w.map(map);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(w as Record<string, unknown>)) {
      if (k === "AND" || k === "OR") out[k] = map(v);
      else if (k === "publishedAt") out.opportunity = { publishedAt: v };
      else if (k === "id") out.opportunityId = v;
      else out[k] = v;
    }
    return out;
  };
  return map(seek) as Prisma.OpportunityMatchScoreWhereInput;
}

// ───────────── Posts ─────────────

/** Longest post query passed to websearch_to_tsquery. */
const MAX_POST_QUERY = 200;

/**
 * Posts matching a websearch-style query ("quoted phrase", or, -exclude) against the GIN-indexed
 * Post."searchVector" (tag names and slugs weighted above body; whole words, no stemming), newest first.
 * With a tag filter the scan is driven by PostTag ("tagId", "createdAt" DESC, "postId" DESC); PostTag."createdAt"
 * copies Post."createdAt", so one (createdAt, id) cursor serves both orders.
 * Prisma cannot express either, so the page of ids comes from raw SQL; visibility is visiblePostSql.
 * Like the other searches there is no total: the query reads one extra row to set `hasMore`.
 */
export async function searchPosts(viewer: Viewer | null, f: { q?: string | undefined; tag?: string | undefined; cursor?: string | undefined }) {
  const { page, after } = keysetStart(SORTS.postNew, f.cursor);
  const blocked = viewer ? await blockedUserIds(viewer.id) : [];
  const q = f.q && terms(f.q).length ? f.q.trim().slice(0, MAX_POST_QUERY) : "";
  const slug = f.tag ? tagSlug(f.tag) : null;
  const [from, at, id] = slug !== null
    ? [
        Prisma.sql`"PostTag" pt JOIN "Post" p ON p.id = pt."postId" WHERE pt."tagId" = (SELECT id FROM "Tag" WHERE slug = ${slug}) AND`,
        Prisma.sql`pt."createdAt"`,
        Prisma.sql`pt."postId"`,
      ]
    : [Prisma.sql`"Post" p WHERE`, Prisma.sql`p."createdAt"`, Prisma.sql`p.id`];
  const filters = Prisma.sql`p."repostOfId" IS NULL AND ${visiblePostSql(blocked)}
    ${q ? Prisma.sql`AND p."searchVector" @@ websearch_to_tsquery('simple', ${q})` : Prisma.empty}
    ${after ? Prisma.sql`AND (${at}, ${id}) < (${after[0]}, ${after[1]})` : Prisma.empty}`;
  const rows = await db.$queryRaw<{ id: string; createdAt: Date }[]>`
    SELECT ${id} AS id, ${at} AS "createdAt" FROM ${from} ${filters} ORDER BY ${at} DESC, ${id} DESC LIMIT ${PAGE_SIZE + 1}`;
  // Hydrate only the visible page, not the look-ahead row.
  const r = keysetResult(SORTS.postNew, rows, page);
  return { ...r, items: await hydratePostIds(viewer, r.items.map((x) => x.id)) };
}

/** Small mixed result set for the global search dropdown / overview. No totals: `more` says whether "see all" has more to show. */
export async function quickSearch(viewer: Viewer | null, q: string) {
  if (terms(q).length === 0) {
    return { people: [], projects: [], organizations: [], opportunities: [], more: { people: false, projects: false, organizations: false, opportunities: false } };
  }
  const [people, projects, organizations, opportunities] = await Promise.all([
    searchPeople(viewer, { q }),
    searchProjects(viewer, { q }),
    searchOrganizations({ q }),
    searchOpportunities(viewer, { q }),
  ]);
  return {
    people: people.items.slice(0, 4),
    projects: projects.items.slice(0, 4),
    organizations: organizations.items.slice(0, 4),
    opportunities: opportunities.items.slice(0, 4),
    more: {
      people: people.items.length > 4 || people.hasMore,
      projects: projects.items.length > 4 || projects.hasMore,
      organizations: organizations.items.length > 4 || organizations.hasMore,
      opportunities: opportunities.items.length > 4 || opportunities.hasMore,
    },
  };
}
