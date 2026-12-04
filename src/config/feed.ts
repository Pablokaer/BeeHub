/**
 * Rule-based feed ranking. Each candidate post gets a relevance score from simple,
 * explainable signals, multiplied by a recency decay. Swapping in a learned ranker
 * later only requires another implementation of `FeedRanker` (src/server/feed.ts).
 *
 * Relevance = social signal (the strongest of who posted it) + profile match (how many of
 * the post's tags are on the viewer's profile). The two add up, so a post that matches the
 * viewer's skills stands out even from strangers, and a matching post from the network ranks
 * highest of all.
 */
export const FEED_CONFIG = {
  /** How far back the "For you" feed looks for candidates. */
  windowDays: 21,
  /**
   * "For you" ranks the union of these pools, each one an indexed query capped at its size, so the
   * viewer's network and profile matches reach the ranker however busy the rest of the site is.
   */
  candidates: {
    network: 250, // newest posts from connections, follows and the viewer's projects/orgs
    profileTags: 150, // newest posts tagged with one of the viewer's profile tags
    opportunities: 100, // posts of the newest open opportunities tagged with one of them
    trending: 40, // most engaged posts site-wide in the last `trendingHours`
    fresh: 60, // newest posts site-wide (discovery)
  },
  trendingHours: 72,
  pageSize: 15,
  /**
   * How the network's posts are read (Latest and the For you network pool), always in SQL. A network of
   * up to this many people, projects and organizations is read source by source from the
   * (authorId | projectId | organizationId, createdAt) indexes. A larger one walks the newest posts and
   * keeps the network's, which stays quick because in a large network they are common.
   */
  networkPerSourceMax: 500,
  /**
   * The walk over the newest posts (large networks only) looks back at most this many days from the top
   * of the page, so a deep page never scans the whole Post table. Latest therefore ends at the first gap
   * of this length in a large network's posts.
   */
  networkScanDays: 90,
  weights: {
    // Social signal: only the strongest one counts.
    ownPost: 2,
    connection: 6,
    followedPerson: 5,
    followedEntity: 4, // followed project or organization
    teamEntity: 5, // a project/org the viewer belongs to
    discovery: 0.5, // no social signal and no profile match (keeps the feed from being empty)
    engagement: 0.6, // × log1p(likes + 2×comments + 3×shares)
  },
  /**
   * Profile match. Each viewer tag has a weight by where it comes from, and every post tag
   * that matches adds `weight × points` (opportunity skills count most), up to `cap`.
   */
  profileMatch: {
    source: {
      skill: 1, // the viewer's skills (capabilities, technical knowledge)
      interest: 0.7, // the viewer's interests
      project: 0.5, // tech and topics of projects the viewer is on
    },
    points: {
      opportunitySkill: 3, // a skill the opportunity asks for
      opportunityTopic: 1.5, // a topic of the opportunity
      postTag: 3.5, // a hashtag on a regular post (two matching skills outrank a plain post from a connection)
    },
    cap: 9,
    /** Extra boost for an open opportunity that matches at least one profile tag. */
    openOpportunity: 2,
  },
  /** Hours for the score to halve. */
  halfLifeHours: 36,
  /** Matching open opportunities stay relevant longer than ordinary posts. */
  opportunityHalfLifeHours: 96,
} as const;
