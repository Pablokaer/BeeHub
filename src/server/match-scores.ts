import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { MATCH_WEIGHTS } from "@/config/matching";
import { scoreMatch, type MatchPerson } from "@/lib/matching-engine";
import { blockedUserIds } from "./authz";
import { db, type Tx } from "./db";
import { env } from "./env";
import { RateLimitError } from "./errors";
import { enqueue, flushInlineJobs } from "./jobs/queue";
import { logger } from "./logger";
import { loadMatchPerson, toOpportunity } from "./matching";
import { publicOpportunityWhere } from "./opportunity-visibility";
import { rateLimit } from "./security/rate-limit";

/**
 * Precomputed "Best match" scores (OpportunityMatchScore), so the match sort can order and
 * paginate in SQL instead of scoring a capped batch of opportunities in memory per request.
 *
 * The table is a cache keyed by (member, opportunity). Each row records the inputs it was
 * computed from, so a row is only used while those inputs are still current:
 * - `stamp`: scoring revision + weights + a hash of the member's matching inputs. A row with
 *   another stamp is treated as missing, even if it was written after a profile change by a
 *   fill that had read the old profile.
 * - `opportunityUpdatedAt`: the opportunity's `updatedAt` when it was scored. Rows whose
 *   opportunity has changed since are deleted before each fill, for the same reason.
 * Rows are also deleted eagerly when the profile or the opportunity changes, to keep the table small.
 *
 * Filling runs on the job queue ("fill-match-scores", one job per member), never in a request:
 * a match search that finds missing or outdated scores enqueues a fill (see requestMatchScoreFill)
 * and shows the scores that are current meanwhile. A profile change of a member who has scores
 * enqueues one too, so they are ready by the next search.
 */

/** Bump when `scoreMatch` changes in a way that alters scores. Weight changes are picked up automatically. */
const SCORING_REVISION = 1;

const SCORING_VERSION = `${SCORING_REVISION}:${hash(JSON.stringify(MATCH_WEIGHTS))}`;

/** Opportunities scored per round trip, and the most rounds one job spends before handing over to a follow-up job. */
const FILL_BATCH = 500;
const MAX_FILL_BATCHES = 40;

const scoringSelect = {
  id: true,
  updatedAt: true,
  collaborationType: true,
  workMode: true,
  experienceLevel: true,
  location: true,
  tags: { select: { kind: true, tag: { select: { slug: true, name: true } } } },
} as const;

function hash(s: string) {
  return createHash("sha1").update(s).digest("hex").slice(0, 12);
}

/** Identifies the scoring version and the member's inputs a score was computed from. */
export function matchScoreStamp(person: MatchPerson) {
  const inputs = {
    ...person,
    skills: person.skills.map((t) => t.slug).sort(),
    interests: person.interests.map((t) => t.slug).sort(),
    availability: [...person.availability].sort(),
    preferredCollabs: [...person.preferredCollabs].sort(),
    preferredWorkModes: [...person.preferredWorkModes].sort(),
  };
  return `${SCORING_VERSION}:${hash(JSON.stringify(inputs))}`;
}

/** The member's matching inputs and the stamp their current scores carry, or null if the user doesn't exist. */
export async function matchScoreContext(userId: string): Promise<{ person: MatchPerson; stamp: string } | null> {
  const person = await loadMatchPerson(userId);
  return person ? { person, stamp: matchScoreStamp(person) } : null;
}

/** Opportunities a member's fill scores: every publicly visible one, except those of members blocked either way. */
async function fillWhere(userId: string): Promise<Prisma.OpportunityWhereInput> {
  const blocked = await blockedUserIds(userId);
  return { AND: [publicOpportunityWhere(), blocked.length ? { OR: [{ createdById: null }, { createdById: { notIn: blocked } }] } : {}] };
}

/**
 * Scores every opportunity the member can see that has no current score, newest first, in batches.
 * Idempotent: rows that are already current are skipped, and concurrent fills skip each other's rows.
 * Returns false when it stopped after MAX_FILL_BATCHES with work left (the caller continues in a new job).
 */
export async function fillMatchScores(userId: string, maxBatches = MAX_FILL_BATCHES): Promise<boolean> {
  // A job queued before the account was deactivated or deleted must not write scores for it again.
  const user = await db.user.findUnique({ where: { id: userId }, select: { status: true } });
  if (user?.status !== "ACTIVE") return true;
  const ctx = await matchScoreContext(userId);
  if (!ctx) return true;
  const { person, stamp } = ctx;
  // Drop scores of opportunities edited since they were scored (missed by the eager invalidation
  // when a fill raced the edit).
  await db.$executeRaw`
    DELETE FROM "OpportunityMatchScore" s USING "Opportunity" o
    WHERE s."userId" = ${userId} AND o.id = s."opportunityId" AND o."updatedAt" <> s."opportunityUpdatedAt"`;
  const missing: Prisma.OpportunityWhereInput = { AND: [await fillWhere(userId), { matchScores: { none: { userId, stamp } } }] };
  for (let i = 0; i < maxBatches; i++) {
    const rows = await db.opportunity.findMany({ where: missing, orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "desc" }], take: FILL_BATCH, select: scoringSelect });
    if (rows.length === 0) return true;
    const ids = rows.map((o) => o.id);
    await db.$transaction([
      // Drops rows with an outdated stamp; rows with the current stamp can't be among `ids`.
      db.opportunityMatchScore.deleteMany({ where: { userId, opportunityId: { in: ids } } }),
      db.opportunityMatchScore.createMany({
        data: rows.map((o) => ({ userId, opportunityId: o.id, score: scoreMatch(person, toOpportunity(o)).score, stamp, opportunityUpdatedAt: o.updatedAt })),
        // A concurrent fill may have written the same rows.
        skipDuplicates: true,
      }),
    ]);
    if (rows.length < FILL_BATCH) return true;
  }
  logger.info("match_scores.fill_continues", { userId, scored: FILL_BATCH * maxBatches });
  return false;
}

const fillKey = (userId: string) => `match-scores:${userId}`;

/**
 * Queues a fill of the member's scores. Deduplicated while it waits: a second request before a worker
 * picks it up is a no-op (the handler releases the key when it starts, so a change made during a run
 * still gets its own fill). Pass `tx` to commit the job with the change that caused it.
 */
export async function enqueueMatchScoreFill(userId: string, tx?: Tx) {
  return enqueue("fill-match-scores", { userId }, { dedupeKey: fillKey(userId), ...(tx ? { tx } : {}) });
}

/** Job handler: fills the member's scores, handing over to a follow-up job when one run is not enough. */
export async function runMatchScoreFill(userId: string, jobId: string) {
  await db.job.updateMany({ where: { id: jobId, dedupeKey: fillKey(userId) }, data: { dedupeKey: null } });
  if (!(await fillMatchScores(userId))) await enqueueMatchScoreFill(userId);
}

/**
 * Called by a match search: whether any opportunity the search can return lacks a current score, or a
 * score is outdated. If so, queues a fill (per-member rate limit, skipped while one is already waiting)
 * and runs it at once when jobs run inline. Returns whether scores are still being computed.
 */
export async function requestMatchScoreFill(userId: string, stamp: string, where: Prisma.OpportunityWhereInput): Promise<boolean> {
  if (!(await scoresIncomplete(userId, stamp, where))) return false;
  const waiting = await db.job.findUnique({ where: { dedupeKey: fillKey(userId) }, select: { id: true } });
  if (!waiting) {
    try {
      await rateLimit("matchScoreFill", userId);
    } catch (err) {
      if (!(err instanceof RateLimitError)) throw err;
      logger.warn("match_scores.fill_rate_limited", { userId });
      return true;
    }
    await enqueueMatchScoreFill(userId);
  }
  if (!env().JOBS_INLINE) return true;
  await flushInlineJobs();
  return scoresIncomplete(userId, stamp, where);
}

async function scoresIncomplete(userId: string, stamp: string, where: Prisma.OpportunityWhereInput) {
  const [missing, stale] = await Promise.all([
    db.opportunity.findFirst({ where: { AND: [where, { matchScores: { none: { userId, stamp } } }] }, select: { id: true } }),
    db.$queryRaw<{ found: number }[]>`
      SELECT 1 AS found FROM "OpportunityMatchScore" s JOIN "Opportunity" o ON o.id = s."opportunityId"
      WHERE s."userId" = ${userId} AND o."updatedAt" <> s."opportunityUpdatedAt" LIMIT 1`,
  ]);
  return missing !== null || stale.length > 0;
}

/** Call when the member's matching inputs change (skills, interests, availability, preferences, level, location). */
export async function invalidateUserMatchScores(userId: string, tx: Tx = db) {
  const { count } = await tx.opportunityMatchScore.deleteMany({ where: { userId } });
  // Only members who use the match sort have scores; recompute theirs in the background.
  if (count > 0) await enqueueMatchScoreFill(userId, tx);
}

/** Call when an opportunity's matching inputs change (tags, collaboration type, work mode, level, location). */
export async function invalidateOpportunityMatchScores(opportunityId: string, tx: Tx = db) {
  await tx.opportunityMatchScore.deleteMany({ where: { opportunityId } });
}
