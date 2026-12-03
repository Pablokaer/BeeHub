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
  /** Max candidates scored per request. */
  maxCandidates: 400,
  pageSize: 15,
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
