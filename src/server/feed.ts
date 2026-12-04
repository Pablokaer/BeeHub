import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { FEED_CONFIG } from "@/config/feed";
import { db } from "./db";
import { blockedUserIds } from "./authz";
import { connectionIds } from "./social/graph";
import { hydratePosts, postSelect, visiblePostWhere, type PostRow } from "./posts";
import type { Viewer } from "./auth/types";

type ProfileTagSource = keyof typeof FEED_CONFIG.profileMatch.source;

/** Everything the ranker knows about the viewer's graph and interests. */
export type FeedContext = {
  viewerId: string;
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

type CandidateRow = Omit<PostRow, "opportunity"> & {
  tags: { tagId: string; tag: { name: string } }[];
  opportunity: (Omit<NonNullable<PostRow["opportunity"]>, "tags"> & { tags: { tagId: string; kind: string; tag: { slug: string; name: string } }[] }) | null;
};
export type Candidate = CandidateRow;

export interface FeedRanker {
  score(post: Candidate, ctx: FeedContext): { score: number; reason: string | null };
}

const MATCH_REASON: Record<ProfileTagSource, string> = {
  skill: "Matches your skills",
  interest: "Related to your interests",
  project: "Related to your projects",
};
/** Strongest first. */
const SOURCE_RANK: ProfileTagSource[] = ["skill", "interest", "project"];

/**
 * How well a post matches the viewer's profile tags: a capped score, and a reason naming the
 * best kind of match and up to two matched tags ("Matches your skills: React, Python").
 */
function profileMatch(p: Candidate, ctx: FeedContext): { score: number; reason: string | null; openOpportunity: boolean } {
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
  const best = SOURCE_RANK.find((src) => matches.some((m) => m.source === src))!;
  const names = matches
    .filter((m) => m.source === best)
    .sort((a, b) => b.value - a.value)
    .slice(0, 2)
    .map((m) => m.name);
  return { score, reason: `${MATCH_REASON[best]}: ${names.join(", ")}`, openOpportunity };
}

/** Deterministic, explainable ranking (see src/config/feed.ts). */
export class RuleBasedRanker implements FeedRanker {
  score(p: Candidate, ctx: FeedContext) {
    const w = FEED_CONFIG.weights;
    // Social signal: the strongest reason this author's post concerns you.
    let social = 0;
    let socialReason: string | null = null;
    const bump = (value: number, why: string | null) => {
      if (value > social) {
        social = value;
        socialReason = why;
      }
    };
    const own = p.authorId === ctx.viewerId;
    if (own) bump(w.ownPost, null);
    if (ctx.connections.has(p.authorId) && !p.projectId && !p.organizationId) bump(w.connection, "From your network");
    if (ctx.followedUsers.has(p.authorId) && !p.projectId && !p.organizationId) bump(w.followedPerson, "From someone you follow");
    if (p.projectId && ctx.teamProjects.has(p.projectId)) bump(w.teamEntity, "From your project");
    if (p.organizationId && ctx.teamOrgs.has(p.organizationId)) bump(w.teamEntity, "From your organization");
    if (p.projectId && ctx.followedProjects.has(p.projectId)) bump(w.followedEntity, "A project you follow");
    if (p.organizationId && ctx.followedOrgs.has(p.organizationId)) bump(w.followedEntity, "An organization you follow");

    // Profile match adds on top. Your own posts always match your own profile, so they get none.
    const match = own ? { score: 0, reason: null, openOpportunity: false } : profileMatch(p, ctx);
    const relevance = social + match.score || w.discovery;
    const reason = match.reason && match.score >= social ? match.reason : socialReason;

    const engagement = Math.log1p(p.likeCount + 2 * p.commentCount + 3 * p.shareCount) * w.engagement;
    const ageHours = (ctx.now.getTime() - p.createdAt.getTime()) / 3_600_000;
    const halfLife = match.openOpportunity ? FEED_CONFIG.opportunityHalfLifeHours : FEED_CONFIG.halfLifeHours;
    const decay = Math.pow(0.5, ageHours / halfLife);
    return { score: (relevance + engagement) * decay, reason };
  }
}

async function buildContext(viewerId: string): Promise<FeedContext> {
  const [connections, follows, projects, orgs, userTags] = await Promise.all([
    connectionIds(viewerId),
    db.follow.findMany({ where: { followerId: viewerId, status: "ACTIVE" }, select: { userId: true, projectId: true, organizationId: true } }),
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
    connections: new Set(connections),
    followedUsers: new Set(follows.flatMap((f) => (f.userId ? [f.userId] : []))),
    followedProjects: new Set(follows.flatMap((f) => (f.projectId ? [f.projectId] : []))),
    followedOrgs: new Set(follows.flatMap((f) => (f.organizationId ? [f.organizationId] : []))),
    teamProjects: new Set(projects.map((p) => p.projectId)),
    teamOrgs: new Set(orgs.map((o) => o.organizationId)),
    profileTags,
    now: new Date(),
  };
}

const candidateSelect = {
  ...postSelect,
  tags: { select: { tagId: true, tag: { select: { name: true } } } },
  opportunity: { select: { ...postSelect.opportunity.select, tags: { select: { tagId: true, kind: true, tag: { select: { slug: true, name: true } } } } } },
} as const;

export type FeedMode = "for-you" | "latest";

/** Posts from the viewer's network: connections, people followed, and projects/orgs followed or joined. */
function networkWhere(viewerId: string, ctx: FeedContext): Prisma.PostWhereInput {
  return {
    OR: [
      { authorId: { in: [viewerId, ...ctx.connections, ...ctx.followedUsers] }, projectId: null, organizationId: null },
      { projectId: { in: [...ctx.followedProjects, ...ctx.teamProjects] } },
      { organizationId: { in: [...ctx.followedOrgs, ...ctx.teamOrgs] } },
    ],
  };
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

type Scored = { row: CandidateRow; score: number; reason: string | null };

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
    newest(networkWhere(viewerId, ctx), cap.network),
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
  const rows = (await db.post.findMany({
    where: { AND: [{ id: { in: ids } }, visiblePostWhere(blocked)] },
    select: candidateSelect,
  })) as unknown as CandidateRow[];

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
    items: hydrated.map((p, i) => ({ post: p, reason: slice[i].reason })),
    hasMore,
    nextCursor: hasMore && last ? encodeCursor({ at: at.getTime(), ...rankKey(last) }) : null,
    mode: "for-you" as FeedMode,
  };
}

/**
 * "For you": see getForYouFeed; pass back `nextCursor` as `cursor` for the next page.
 * "Latest": the viewer's network and follows in reverse-chronological order, by page number.
 */
export async function getFeed(
  viewer: Viewer,
  opts: { mode?: FeedMode; page?: number; cursor?: string } = {},
  ranker: FeedRanker = new RuleBasedRanker(),
) {
  const mode = opts.mode ?? "for-you";
  const [ctx, blocked] = await Promise.all([buildContext(viewer.id), blockedUserIds(viewer.id)]);
  if (mode === "for-you") return getForYouFeed(viewer, ctx, blocked, opts.cursor, ranker);

  const page = Math.max(1, opts.page ?? 1);
  const size = FEED_CONFIG.pageSize;
  const rows = await db.post.findMany({
    where: { AND: [visiblePostWhere(blocked), networkWhere(viewer.id, ctx)] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * size,
    take: size + 1,
    select: postSelect,
  });
  const items = await hydratePosts(viewer, rows.slice(0, size));
  return { items: items.map((p) => ({ post: p, reason: null as string | null })), hasMore: rows.length > size, nextCursor: null as string | null, mode };
}

/** Public, signed-out view: most recent public posts. */
export async function getPublicFeed(take = 10) {
  const rows = await db.post.findMany({ where: visiblePostWhere(), orderBy: { createdAt: "desc" }, take, select: postSelect });
  return hydratePosts(null, rows);
}
