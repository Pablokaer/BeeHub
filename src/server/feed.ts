import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { FEED_CONFIG } from "@/config/feed";
import { db } from "./db";
import { blockedUserIds } from "./authz";
import { hydratePosts, postSelect, visiblePostWhere, type PostRow } from "./posts";
import type { Viewer } from "./auth/types";
import type { FeedMessages } from "@/lib/i18n/messages/feed";
import { fill } from "@/lib/i18n/text";

type ProfileTagSource = keyof typeof FEED_CONFIG.profileMatch.source;

/** Everything the ranker knows about the viewer's graph and interests. */
export type FeedContext = {
  viewerId: string;
  /** Connections and people followed, among the authors being ranked only (see addAuthorTies). */
  connections: Set<string>;
  followedUsers: Set<string>;
  followedProjects: Set<string>;
  followedOrgs: Set<string>;
  teamProjects: Set<string>;
  teamOrgs: Set<string>;
  /** The viewer's profile tags, each with the strongest place it comes from. */
  profileTags: Map<string, ProfileTagSource>;
  now: Date;
};

type CandidateRow = Prisma.PostGetPayload<{ select: typeof candidateSelect }>;
export type Candidate = CandidateRow;

/**
 * Why a post is in "For you", as data: the page words it in the reader's language with `feedReasonText`
 * (I18N-02). A profile match names its strongest kind of match and up to two matched tags.
 */
export type FeedReason =
  | { kind: "network" | "followedPerson" | "teamProject" | "teamOrg" | "followedProject" | "followedOrg" }
  | { kind: ProfileTagSource; tags: string[] };

/** "From your network", "Matches your skills: React, Python", in the catalog's language. */
export function feedReasonText(reason: FeedReason | null | undefined, t: FeedMessages): string | null {
  if (!reason) return null;
  if ("tags" in reason) return fill(t.reasons[reason.kind], { tags: reason.tags.join(", ") });
  return t.reasons[reason.kind];
}

export interface FeedRanker {
  score(post: Candidate, ctx: FeedContext): { score: number; reason: FeedReason | null };
}
/** Strongest first. */
const SOURCE_RANK: ProfileTagSource[] = ["skill", "interest", "project"];

/**
 * How well a post matches the viewer's profile tags: a capped score, and a reason naming the
 * best kind of match and up to two matched tags ("Matches your skills: React, Python").
 */
function profileMatch(p: Candidate, ctx: FeedContext): { score: number; reason: FeedReason | null; openOpportunity: boolean } {
  const cfg = FEED_CONFIG.profileMatch;
  const matched = new Map<string, { name: string; source: ProfileTagSource; value: number }>();
  const add = (tagId: string, name: string, points: number) => {
    const source = ctx.profileTags.get(tagId);
    if (!source) return;
    const value = cfg.source[source] * points;
    const prev = matched.get(tagId);
    if (!prev || value > prev.value) matched.set(tagId, { name, source, value });
  };
  for (const t of p.opportunity?.tags ?? []) add(t.tagId, t.tag.name, t.kind === "SKILL" ? cfg.points.opportunitySkill : cfg.points.opportunityTopic);
  for (const t of p.tags) add(t.tagId, t.tag.name, cfg.points.postTag);
  if (matched.size === 0) return { score: 0, reason: null, openOpportunity: false };

  const matches = [...matched.values()];
  const openOpportunity = p.opportunity?.status === "OPEN";
  const total = matches.reduce((n, m) => n + m.value, 0);
  const score = Math.min(total, cfg.cap) + (openOpportunity ? cfg.openOpportunity : 0);
  const best = SOURCE_RANK.find((src) => matches.some((m) => m.source === src)) ?? "skill";
  const names = matches
    .filter((m) => m.source === best)
    .sort((a, b) => b.value - a.value)
    .slice(0, 2)
    .map((m) => m.name);
  return { score, reason: { kind: best, tags: names }, openOpportunity };
}

/** Deterministic, explainable ranking (see src/config/feed.ts). */
export class RuleBasedRanker implements FeedRanker {
  score(p: Candidate, ctx: FeedContext) {
    const w = FEED_CONFIG.weights;
    // Social signal: the strongest reason this author's post concerns you.
    let social = 0;
    let socialReason: FeedReason | null = null;
    const bump = (value: number, why: FeedReason | null) => {
      if (value > social) {
        social = value;
        socialReason = why;
      }
    };
    const own = p.authorId === ctx.viewerId;
    if (own) bump(w.ownPost, null);
    if (ctx.connections.has(p.authorId) && !p.projectId && !p.organizationId) bump(w.connection, { kind: "network" });
    if (ctx.followedUsers.has(p.authorId) && !p.projectId && !p.organizationId) bump(w.followedPerson, { kind: "followedPerson" });
    if (p.projectId && ctx.teamProjects.has(p.projectId)) bump(w.teamEntity, { kind: "teamProject" });
    if (p.organizationId && ctx.teamOrgs.has(p.organizationId)) bump(w.teamEntity, { kind: "teamOrg" });
    if (p.projectId && ctx.followedProjects.has(p.projectId)) bump(w.followedEntity, { kind: "followedProject" });
    if (p.organizationId && ctx.followedOrgs.has(p.organizationId)) bump(w.followedEntity, { kind: "followedOrg" });

    // Profile match adds on top. Your own posts always match your own profile, so they get none.
    const match: ReturnType<typeof profileMatch> = own ? { score: 0, reason: null, openOpportunity: false } : profileMatch(p, ctx);
    const relevance = social + match.score || w.discovery;
    const reason = match.reason && match.score >= social ? match.reason : socialReason;

    const engagement = Math.log1p(p.likeCount + 2 * p.commentCount + 3 * p.shareCount) * w.engagement;
    const ageHours = (ctx.now.getTime() - p.createdAt.getTime()) / 3_600_000;
    const halfLife = match.openOpportunity ? FEED_CONFIG.opportunityHalfLifeHours : FEED_CONFIG.halfLifeHours;
    const decay = Math.pow(0.5, ageHours / halfLife);
    return { score: (relevance + engagement) * decay, reason };
  }
}

/**
 * The viewer's teams, followed projects/orgs and profile tags. Ties to people (connections, people
 * followed) are looked up later for the candidates' authors only, so a large network is never loaded.
 */
async function buildContext(viewerId: string): Promise<FeedContext> {
  const [follows, projects, orgs, userTags] = await Promise.all([
    db.follow.findMany({ where: { followerId: viewerId, status: "ACTIVE", userId: null }, select: { projectId: true, organizationId: true } }),
    db.projectMember.findMany({ where: { userId: viewerId }, select: { projectId: true } }),
    db.organizationMember.findMany({ where: { userId: viewerId }, select: { organizationId: true } }),
    db.userTag.findMany({ where: { userId: viewerId }, select: { tagId: true, kind: true } }),
  ]);
  const projectTags = projects.length
    ? await db.projectTag.findMany({ where: { projectId: { in: projects.map((p) => p.projectId) } }, select: { tagId: true } })
    : [];
  // Strongest source wins: a tag that is both a skill and an interest counts as a skill.
  const profileTags = new Map<string, ProfileTagSource>();
  const put = (tagId: string, source: ProfileTagSource) => {
    const prev = profileTags.get(tagId);
    if (!prev || SOURCE_RANK.indexOf(source) < SOURCE_RANK.indexOf(prev)) profileTags.set(tagId, source);
  };
  for (const t of userTags) put(t.tagId, t.kind === "SKILL" ? "skill" : "interest");
  for (const t of projectTags) put(t.tagId, "project");
  return {
    viewerId,
    connections: new Set(),
    followedUsers: new Set(),
    followedProjects: new Set(follows.flatMap((f) => (f.projectId ? [f.projectId] : []))),
    followedOrgs: new Set(follows.flatMap((f) => (f.organizationId ? [f.organizationId] : []))),
    teamProjects: new Set(projects.map((p) => p.projectId)),
    teamOrgs: new Set(orgs.map((o) => o.organizationId)),
    profileTags,
    now: new Date(),
  };
}

/** Fills in which of these authors the viewer is connected with or follows. */
async function addAuthorTies(ctx: FeedContext, authorIds: string[]) {
  if (authorIds.length === 0) return;
  const viewerId = ctx.viewerId;
  const [connections, follows] = await Promise.all([
    db.connection.findMany({
      where: { status: "ACCEPTED", OR: [{ userAId: viewerId, userBId: { in: authorIds } }, { userBId: viewerId, userAId: { in: authorIds } }] },
      select: { userAId: true, userBId: true },
    }),
    db.follow.findMany({ where: { followerId: viewerId, status: "ACTIVE", userId: { in: authorIds } }, select: { userId: true } }),
  ]);
  for (const c of connections) ctx.connections.add(c.userAId === viewerId ? c.userBId : c.userAId);
  for (const f of follows) if (f.userId) ctx.followedUsers.add(f.userId);
}

const candidateSelect = {
  ...postSelect,
  tags: { select: { tagId: true, tag: { select: { name: true } } } },
  opportunity: { select: { ...postSelect.opportunity.select, tags: { select: { tagId: true, kind: true, tag: { select: { slug: true, name: true } } } } } },
} as const;

export type FeedMode = "for-you" | "latest";

/** A post's position in reverse-chronological order: where a Latest page continues. */
type PostKey = { createdAt: Date; id: string };

/*
 * The viewer's network, as SQL over Connection, Follow and the membership tables, so its size never
 * turns into bind parameters. Each yields one id column.
 */
const networkPeople = (v: string) => Prisma.sql`
  SELECT ${v}::text AS id
  UNION SELECT "userBId" FROM "Connection" WHERE "userAId" = ${v} AND status = 'ACCEPTED'
  UNION SELECT "userAId" FROM "Connection" WHERE "userBId" = ${v} AND status = 'ACCEPTED'
  UNION SELECT "userId" FROM "Follow" WHERE "followerId" = ${v} AND status = 'ACTIVE' AND "userId" IS NOT NULL`;
const networkProjects = (v: string) => Prisma.sql`
  SELECT "projectId" AS id FROM "Follow" WHERE "followerId" = ${v} AND status = 'ACTIVE' AND "projectId" IS NOT NULL
  UNION SELECT "projectId" FROM "ProjectMember" WHERE "userId" = ${v}`;
const networkOrgs = (v: string) => Prisma.sql`
  SELECT "organizationId" AS id FROM "Follow" WHERE "followerId" = ${v} AND status = 'ACTIVE' AND "organizationId" IS NOT NULL
  UNION SELECT "organizationId" FROM "OrganizationMember" WHERE "userId" = ${v}`;

type Bounds = { since?: Date | undefined; until?: Date | undefined; before?: PostKey | undefined };

/** The author of `authorCol` is active and neither blocks nor is blocked by the viewer (see visiblePostWhere). */
const visibleAuthorSql = (v: string, authorCol: Prisma.Sql) => Prisma.sql`
  EXISTS (SELECT 1 FROM "User" u WHERE u.id = ${authorCol} AND u.status = 'ACTIVE')
  AND NOT EXISTS (SELECT 1 FROM "Block" b WHERE (b."blockerId" = ${v} AND b."blockedId" = ${authorCol}) OR (b."blockerId" = ${authorCol} AND b."blockedId" = ${v}))`;

/** A published post `p` inside the time bounds. */
const publishedInSql = (bounds: Bounds) => Prisma.sql`p.status = 'PUBLISHED'
  ${bounds.since ? Prisma.sql`AND p."createdAt" >= ${bounds.since}` : Prisma.empty}
  ${bounds.until ? Prisma.sql`AND p."createdAt" <= ${bounds.until}` : Prisma.empty}
  ${bounds.before ? Prisma.sql`AND (p."createdAt", p.id) < (${bounds.before.createdAt}, ${bounds.before.id})` : Prisma.empty}`;

/** visiblePostWhere for the viewer, plus the time bounds, as a condition on `p`. */
const visiblePostSql = (v: string, bounds: Bounds) => Prisma.sql`${publishedInSql(bounds)}
  AND ${visibleAuthorSql(v, Prisma.raw('p."authorId"'))}
  AND (p."projectId" IS NULL OR EXISTS (SELECT 1 FROM "Project" pr WHERE pr.id = p."projectId" AND pr.status = 'ACTIVE' AND pr.visibility = 'PUBLIC'))
  AND (p."organizationId" IS NULL OR EXISTS (SELECT 1 FROM "Organization" o WHERE o.id = p."organizationId" AND o.status = 'ACTIVE'))`;

/**
 * Ids of the newest visible posts from the viewer's network (connections, people followed, and
 * projects/orgs followed or joined), newest first, inside the bounds. A small network is read source
 * by source from the per-source indexes; a large one walks the newest posts, at most
 * FEED_CONFIG.networkScanDays back from the top of the page, and tests each against the network (see
 * FEED_CONFIG.networkPerSourceMax).
 */
async function networkPostIds(viewerId: string, take: number, bounds: Bounds = {}) {
  const max = FEED_CONFIG.networkPerSourceMax;
  const [counted] = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM (
      (${networkPeople(viewerId)}) UNION ALL (${networkProjects(viewerId)}) UNION ALL (${networkOrgs(viewerId)}) LIMIT ${max + 1}
    ) s`;
  const visible = visiblePostSql(viewerId, bounds);
  // The walk is bounded in time (FEED_CONFIG.networkScanDays) from the top of the page.
  const top = bounds.before?.createdAt ?? bounds.until ?? new Date();
  const floor = new Date(top.getTime() - FEED_CONFIG.networkScanDays * 86400 * 1000);
  const walkVisible = visiblePostSql(viewerId, { ...bounds, since: bounds.since && bounds.since > floor ? bounds.since : floor });
  const order = Prisma.sql`ORDER BY p."createdAt" DESC, p.id DESC LIMIT ${take}`;
  // Per source, the (…, createdAt) index alone gives the order; WITH TIES keeps every post tied with
  // the last one, so the outer sort by (createdAt, id) still sees the right posts. Sorting by id here
  // too would make each source read all its posts, and the plan cost would turn on JIT compilation.
  const perSource = Prisma.sql`ORDER BY p."createdAt" DESC FETCH FIRST (${take}) ROWS WITH TIES`;
  const rows =
    (counted?.n ?? 0) <= max
      ? await db.$queryRaw<{ id: string }[]>`
          SELECT x.id FROM (
            SELECT p.* FROM (${networkPeople(viewerId)}) s CROSS JOIN LATERAL (
              SELECT p.id, p."createdAt" FROM "Post" p
              WHERE p."authorId" = s.id AND p."projectId" IS NULL AND p."organizationId" IS NULL
                AND ${publishedInSql(bounds)} ${perSource}) p
            WHERE ${visibleAuthorSql(viewerId, Prisma.raw("s.id"))}
            UNION
            SELECT p.* FROM (${networkProjects(viewerId)}) s CROSS JOIN LATERAL (
              SELECT p.id, p."createdAt" FROM "Post" p WHERE p."projectId" = s.id AND ${visible} ${perSource}) p
            UNION -- Post_single_entity already keeps a post to one source; UNION keeps ids unique regardless
            SELECT p.* FROM (${networkOrgs(viewerId)}) s CROSS JOIN LATERAL (
              SELECT p.id, p."createdAt" FROM "Post" p WHERE p."organizationId" = s.id AND ${visible} ${perSource}) p
          ) x ORDER BY x."createdAt" DESC, x.id DESC LIMIT ${take}`
      : // EXISTS rather than IN (subquery): every test can fall back to a key lookup, so Postgres never has to
        // rescan the network for each post when it is too big to hash.
        await db.$queryRaw<{ id: string }[]>`
          SELECT p.id FROM "Post" p
          WHERE ${walkVisible} AND (
            (p."projectId" IS NULL AND p."organizationId" IS NULL AND (
              p."authorId" = ${viewerId}
              OR EXISTS (SELECT 1 FROM "Connection" c WHERE c."userAId" = ${viewerId} AND c."userBId" = p."authorId" AND c.status = 'ACCEPTED')
              OR EXISTS (SELECT 1 FROM "Connection" c WHERE c."userAId" = p."authorId" AND c."userBId" = ${viewerId} AND c.status = 'ACCEPTED')
              OR EXISTS (SELECT 1 FROM "Follow" f WHERE f."followerId" = ${viewerId} AND f."userId" = p."authorId" AND f.status = 'ACTIVE')))
            OR (p."projectId" IS NOT NULL AND (
              EXISTS (SELECT 1 FROM "Follow" f WHERE f."followerId" = ${viewerId} AND f."projectId" = p."projectId" AND f.status = 'ACTIVE')
              OR EXISTS (SELECT 1 FROM "ProjectMember" m WHERE m."projectId" = p."projectId" AND m."userId" = ${viewerId})))
            OR (p."organizationId" IS NOT NULL AND (
              EXISTS (SELECT 1 FROM "Follow" f WHERE f."followerId" = ${viewerId} AND f."organizationId" = p."organizationId" AND f.status = 'ACTIVE')
              OR EXISTS (SELECT 1 FROM "OrganizationMember" m WHERE m."organizationId" = p."organizationId" AND m."userId" = ${viewerId}))))
          ${order}`;
  return rows.map((r) => r.id);
}

/**
 * Where a "For you" page continues: the clock the first page was ranked at, so every page ranks the
 * same candidates the same way, and the sort key of the last post shown.
 */
type ForYouCursor = { at: number; score: number; createdAt: number; id: string };

function encodeCursor(c: ForYouCursor) {
  return Buffer.from(JSON.stringify([c.at, c.score, c.createdAt, c.id])).toString("base64url");
}

/** Null (start from the first page) unless the cursor is well formed and its clock is inside the window. */
function decodeCursor(raw: string | undefined, now: Date): ForYouCursor | null {
  if (!raw || raw.length > 256) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(parsed)) return null;
    const [at, score, createdAt, id] = parsed as unknown[];
    if (![at, score, createdAt].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    if (typeof id !== "string" || id.length === 0 || id.length > 64) return null;
    const earliest = now.getTime() - FEED_CONFIG.windowDays * 86400 * 1000;
    if ((at as number) < earliest || (at as number) > now.getTime()) return null;
    return { at: at as number, score: score as number, createdAt: createdAt as number, id };
  } catch {
    return null;
  }
}

type Scored = { row: CandidateRow; score: number; reason: FeedReason | null };

/** Highest score first, then newest, then id: a total order, so a cursor names one position. */
function byRank(a: { score: number; createdAt: number; id: string }, b: { score: number; createdAt: number; id: string }) {
  return b.score - a.score || b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}
const rankKey = (s: Scored) => ({ score: s.score, createdAt: s.row.createdAt.getTime(), id: s.row.id });

/**
 * The ids "For you" ranks: the union of the pools in FEED_CONFIG.candidates, each an indexed query
 * capped at its size, all posted between the window start and `at`.
 */
async function forYouCandidateIds(viewerId: string, ctx: FeedContext, blocked: string[], at: Date): Promise<string[]> {
  const cap = FEED_CONFIG.candidates;
  const window = { gte: new Date(at.getTime() - FEED_CONFIG.windowDays * 86400 * 1000), lte: at };
  const tagIds = [...ctx.profileTags.keys()];
  const newest = (where: Prisma.PostWhereInput, take: number) =>
    db.post
      .findMany({ where: { AND: [visiblePostWhere(blocked), { createdAt: window }, where] }, orderBy: { createdAt: "desc" }, take, select: { id: true } })
      .then((rows) => rows.map((r) => r.id));
  const none = Promise.resolve([] as string[]);

  const [network, tagged, opportunities, trending, fresh] = await Promise.all([
    networkPostIds(viewerId, cap.network, { since: window.gte, until: at }),
    tagIds.length ? newest({ tags: { some: { tagId: { in: tagIds } } } }, cap.profileTags) : none,
    tagIds.length
      ? db.opportunity
          .findMany({
            where: { status: "OPEN", publishedAt: window, tags: { some: { tagId: { in: tagIds } } } },
            orderBy: { publishedAt: "desc" },
            take: cap.opportunities,
            select: { id: true },
          })
          .then((opps) => (opps.length ? newest({ opportunityId: { in: opps.map((o) => o.id) } }, cap.opportunities) : []))
      : none,
    // Visibility is checked when the candidates are loaded.
    db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Post"
      WHERE status = 'PUBLISHED' AND "createdAt" >= ${new Date(at.getTime() - FEED_CONFIG.trendingHours * 3_600_000)} AND "createdAt" <= ${at}
      ORDER BY ("likeCount" + 2 * "commentCount" + 3 * "shareCount") DESC, "createdAt" DESC
      LIMIT ${cap.trending}`.then((rows) => rows.map((r) => r.id)),
    newest({}, cap.fresh),
  ]);
  return [...new Set([...network, ...tagged, ...opportunities, ...trending, ...fresh])];
}

/**
 * "For you": candidates from the viewer's network, their profile tags and the whole site (see
 * forYouCandidateIds), scored by the ranker. Pages continue from a cursor that pins the ranking clock,
 * so later pages neither repeat nor skip posts.
 */
async function getForYouFeed(viewer: Viewer, ctx: FeedContext, blocked: string[], rawCursor: string | undefined, ranker: FeedRanker) {
  const size = FEED_CONFIG.pageSize;
  const cursor = decodeCursor(rawCursor, ctx.now);
  const at = cursor ? new Date(cursor.at) : ctx.now;
  ctx.now = at;

  const ids = await forYouCandidateIds(viewer.id, ctx, blocked, at);
  const rows: CandidateRow[] = await db.post.findMany({
    where: { AND: [{ id: { in: ids } }, visiblePostWhere(blocked)] },
    select: candidateSelect,
  });
  await addAuthorTies(ctx, [...new Set(rows.map((r) => r.authorId))]);

  const scored = rows.map((r): Scored => ({ row: r, ...ranker.score(r, ctx) })).sort((a, b) => byRank(rankKey(a), rankKey(b)));
  const rest = cursor ? scored.filter((s) => byRank(cursor, rankKey(s)) < 0) : scored;
  const slice = rest.slice(0, size);
  const last = slice.at(-1);
  const hasMore = rest.length > size;

  const posts: PostRow[] = slice.map((s) => {
    const { tags: _tags, ...row } = s.row;
    void _tags;
    return {
      ...row,
      opportunity: row.opportunity
        ? { ...row.opportunity, tags: row.opportunity.tags.filter((t) => t.kind === "SKILL").slice(0, 6).map((t) => ({ tag: t.tag })) }
        : null,
    } as PostRow;
  });
  const hydrated = await hydratePosts(viewer, posts);
  return {
    items: hydrated.map((p, i) => ({ post: p, reason: slice[i]?.reason ?? null })),
    hasMore,
    nextCursor: hasMore && last ? encodeCursor({ at: at.getTime(), ...rankKey(last) }) : null,
    mode: "for-you" as FeedMode,
  };
}

function encodeLatestCursor(k: PostKey) {
  return Buffer.from(JSON.stringify([k.createdAt.getTime(), k.id])).toString("base64url");
}

/** Null (start from the first page) unless the cursor is a well-formed [createdAt ms, id] no later than tomorrow. */
function decodeLatestCursor(raw: string | undefined, now: Date): PostKey | null {
  if (!raw || raw.length > 256) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [createdAt, id] = parsed as unknown[];
    if (typeof createdAt !== "number" || !Number.isSafeInteger(createdAt)) return null;
    if (createdAt < 0 || createdAt > now.getTime() + 86400 * 1000) return null;
    if (typeof id !== "string" || id.length === 0 || id.length > 64) return null;
    return { createdAt: new Date(createdAt), id };
  } catch {
    return null;
  }
}

/** "Latest": the viewer's network, newest first, continuing after the cursor's post. */
async function getLatestFeed(viewer: Viewer, rawCursor: string | undefined) {
  const size = FEED_CONFIG.pageSize;
  const before = decodeLatestCursor(rawCursor, new Date()) ?? undefined;
  const ids = await networkPostIds(viewer.id, size + 1, { before });
  const page = ids.slice(0, size);
  const rows = await db.post.findMany({ where: { id: { in: page } }, select: postSelect });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = page.flatMap((id) => byId.get(id) ?? []);
  const items = await hydratePosts(viewer, ordered);
  const last = ordered.at(-1);
  const hasMore = ids.length > size;
  return {
    items: items.map((p) => ({ post: p, reason: null as FeedReason | null })),
    hasMore,
    nextCursor: hasMore && last ? encodeLatestCursor(last) : null,
    mode: "latest" as FeedMode,
  };
}

/**
 * "For you" (see getForYouFeed) or "Latest" (see getLatestFeed). Both continue from an opaque cursor:
 * pass back `nextCursor` as `cursor` for the next page. A malformed cursor starts from the first page.
 */
export async function getFeed(viewer: Viewer, opts: { mode?: FeedMode | undefined; cursor?: string | undefined } = {}, ranker: FeedRanker = new RuleBasedRanker()) {
  if ((opts.mode ?? "for-you") === "latest") return getLatestFeed(viewer, opts.cursor);
  const [ctx, blocked] = await Promise.all([buildContext(viewer.id), blockedUserIds(viewer.id)]);
  return getForYouFeed(viewer, ctx, blocked, opts.cursor, ranker);
}

/** Public, signed-out view: most recent public posts. */
export async function getPublicFeed(take = 10) {
  const rows = await db.post.findMany({ where: visiblePostWhere(), orderBy: { createdAt: "desc" }, take, select: postSelect });
  return hydratePosts(null, rows);
}
