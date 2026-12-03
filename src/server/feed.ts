import "server-only";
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

/**
 * "For you": candidates from the last N days, scored by the ranker, paged in memory.
 * "Latest": the viewer's network and follows in reverse-chronological order.
 */
export async function getFeed(viewer: Viewer, opts: { mode?: FeedMode; page?: number } = {}, ranker: FeedRanker = new RuleBasedRanker()) {
  const mode = opts.mode ?? "for-you";
  const page = Math.max(1, opts.page ?? 1);
  const size = FEED_CONFIG.pageSize;
  const [ctx, blocked] = await Promise.all([buildContext(viewer.id), blockedUserIds(viewer.id)]);

  const networkWhere = {
    OR: [
      { authorId: { in: [viewer.id, ...ctx.connections, ...ctx.followedUsers] }, projectId: null, organizationId: null },
      { projectId: { in: [...ctx.followedProjects, ...ctx.teamProjects] } },
      { organizationId: { in: [...ctx.followedOrgs, ...ctx.teamOrgs] } },
    ],
  };

  if (mode === "latest") {
    const rows = await db.post.findMany({
      where: { AND: [visiblePostWhere(blocked), networkWhere] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * size,
      take: size + 1,
      select: postSelect,
    });
    const items = await hydratePosts(viewer, rows.slice(0, size));
    return { items: items.map((p) => ({ post: p, reason: null as string | null })), hasMore: rows.length > size, mode };
  }

  const since = new Date(Date.now() - FEED_CONFIG.windowDays * 86400 * 1000);
  const rows = (await db.post.findMany({
    where: { AND: [visiblePostWhere(blocked), { createdAt: { gte: since } }] },
    orderBy: { createdAt: "desc" },
    take: FEED_CONFIG.maxCandidates,
    select: candidateSelect,
  })) as unknown as CandidateRow[];

  const scored = rows
    .map((r) => ({ row: r, ...ranker.score(r, ctx) }))
    .sort((a, b) => b.score - a.score || b.row.createdAt.getTime() - a.row.createdAt.getTime());

  const slice = scored.slice((page - 1) * size, page * size);
  const posts: PostRow[] = slice.map((s) => {
    const { tags: _tags, ...rest } = s.row;
    void _tags;
    return {
      ...rest,
      opportunity: rest.opportunity
        ? { ...rest.opportunity, tags: rest.opportunity.tags.filter((t) => t.kind === "SKILL").slice(0, 6).map((t) => ({ tag: t.tag })) }
        : null,
    } as PostRow;
  });
  const hydrated = await hydratePosts(viewer, posts);
  return {
    items: hydrated.map((p, i) => ({ post: p, reason: slice[i].reason })),
    hasMore: scored.length > page * size,
    mode,
  };
}

/** Public, signed-out view: most recent public posts. */
export async function getPublicFeed(take = 10) {
  const rows = await db.post.findMany({ where: visiblePostWhere(), orderBy: { createdAt: "desc" }, take, select: postSelect });
  return hydratePosts(null, rows);
}
