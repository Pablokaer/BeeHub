import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { MATCH_WEIGHTS } from "@/config/matching";
import { scoreMatch, type MatchPerson } from "@/lib/matching-engine";
import { db, type Tx } from "./db";
import { logger } from "./logger";
import { loadMatchPerson, toOpportunity } from "./matching";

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
 * TODO(#13): there is no job queue yet, so filling and invalidation run inline. Once the job
 * queue lands, move the fill to a job enqueued on profile/opportunity changes.
 */

/** Bump when `scoreMatch` changes in a way that alters scores. Weight changes are picked up automatically. */
const SCORING_REVISION = 1;

const SCORING_VERSION = `${SCORING_REVISION}:${hash(JSON.stringify(MATCH_WEIGHTS))}`;

/** Opportunities scored per round trip, and the most rounds one request may spend filling. */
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

/**
 * Scores every opportunity matching `where` that has no current score for the member and stores
 * the result. Returns the member's matching inputs and the stamp current scores carry, or null
 * if the user doesn't exist.
 */
export async function refreshMatchScores(userId: string, where: Prisma.OpportunityWhereInput): Promise<{ person: MatchPerson; stamp: string } | null> {
  const person = await loadMatchPerson(userId);
  if (!person) return null;
  const stamp = matchScoreStamp(person);
  // Drop scores of opportunities edited since they were scored (missed by the eager invalidation
  // when a fill raced the edit).
  await db.$executeRaw`
    DELETE FROM "OpportunityMatchScore" s USING "Opportunity" o
    WHERE s."userId" = ${userId} AND o.id = s."opportunityId" AND o."updatedAt" <> s."opportunityUpdatedAt"`;
  const missing: Prisma.OpportunityWhereInput = { AND: [where, { matchScores: { none: { userId, stamp } } }] };
  for (let i = 0; ; i++) {
    if (i === MAX_FILL_BATCHES) {
      // Newest opportunities are scored first, so only the oldest are left out of this response;
      // the next search continues. TODO(#13): move the fill to the job queue to lift this cap.
      logger.warn("match_scores.fill_capped", { userId, scored: FILL_BATCH * MAX_FILL_BATCHES });
      break;
    }
    const rows = await db.opportunity.findMany({ where: missing, orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "desc" }], take: FILL_BATCH, select: scoringSelect });
    if (rows.length === 0) break;
    const ids = rows.map((o) => o.id);
    await db.$transaction([
      // Drops rows with an outdated stamp; rows with the current stamp can't be among `ids`.
      db.opportunityMatchScore.deleteMany({ where: { userId, opportunityId: { in: ids } } }),
      db.opportunityMatchScore.createMany({
        data: rows.map((o) => ({ userId, opportunityId: o.id, score: scoreMatch(person, toOpportunity(o)).score, stamp, opportunityUpdatedAt: o.updatedAt })),
        // A concurrent request may have filled the same rows.
        skipDuplicates: true,
      }),
    ]);
    if (rows.length < FILL_BATCH) break;
  }
  return { person, stamp };
}

/** Call when the member's matching inputs change (skills, interests, availability, preferences, level, location). */
export async function invalidateUserMatchScores(userId: string, tx: Tx = db) {
  await tx.opportunityMatchScore.deleteMany({ where: { userId } });
}

/** Call when an opportunity's matching inputs change (tags, collaboration type, work mode, level, location). */
export async function invalidateOpportunityMatchScores(opportunityId: string, tx: Tx = db) {
  await tx.opportunityMatchScore.deleteMany({ where: { opportunityId } });
}
