import "server-only";
import { db } from "../db";
import { RateLimitError } from "../errors";

export type RateRule = { limit: number; windowSec: number };

/** Central catalogue of limits for sensitive operations. */
export const RATE_RULES = {
  login: { limit: 10, windowSec: 15 * 60 },
  // Per account, any IP: free consecutive attempts, then exponential backoff (see backoffLimit).
  // The window is how long an idle streak is remembered.
  loginAccount: { limit: 5, windowSec: 24 * 60 * 60 },
  // Second-factor codes per account (sign-in step, step-up, enrolment, recovery codes, turning it off):
  // free attempts, then exponential backoff (see backoffLimit). The window is how long a streak is remembered.
  twoFactor: { limit: 5, windowSec: 24 * 60 * 60 },
  signup: { limit: 5, windowSec: 60 * 60 },
  // Site-wide signup cap used when the client address is unknown (no trusted proxy).
  signupGlobal: { limit: 100, windowSec: 60 * 60 },
  passwordReset: { limit: 5, windowSec: 60 * 60 },
  // Per address when the client address is unknown: high enough that others can't easily lock the owner out.
  passwordResetAddress: { limit: 20, windowSec: 60 * 60 },
  verifyEmail: { limit: 5, windowSec: 60 * 60 },
  // Each request mails both the new and the current address.
  emailChange: { limit: 5, windowSec: 60 * 60 },
  post: { limit: 30, windowSec: 60 * 60 },
  comment: { limit: 60, windowSec: 60 * 60 },
  message: { limit: 120, windowSec: 60 * 60 },
  newConversation: { limit: 20, windowSec: 24 * 60 * 60 },
  connectionRequest: { limit: 50, windowSec: 24 * 60 * 60 },
  application: { limit: 30, windowSec: 24 * 60 * 60 },
  // Member actions that notify others or claim shared resources (LAUNCH-08); per account, generous for real use.
  // A first publish enqueues match notifications to up to 50 members and an announcement post.
  opportunityPublish: { limit: 10, windowSec: 24 * 60 * 60 },
  // Notifies the target member (or asks them to approve).
  follow: { limit: 200, windowSec: 24 * 60 * 60 },
  // Likes and unlikes; a like notifies the post's author.
  like: { limit: 500, windowSec: 60 * 60 },
  // Notifies every owner and admin of the target project or organization.
  partnershipRequest: { limit: 20, windowSec: 24 * 60 * 60 },
  // Each claims a handle in the namespace shared with members (squatting).
  projectCreate: { limit: 10, windowSec: 24 * 60 * 60 },
  organizationCreate: { limit: 10, windowSec: 24 * 60 * 60 },
  // Rewrites the search vector and tags.
  profileUpdate: { limit: 60, windowSec: 60 * 60 },
  // Saving the interface language to the account (the switcher; signed-out visitors only get a cookie).
  localeUpdate: { limit: 30, windowSec: 60 * 60 },
  upload: { limit: 60, windowSec: 60 * 60 },
  // Background re-scoring of every visible opportunity, queued by a "Best match" search that finds
  // missing scores (src/server/match-scores.ts). Skipped, not refused, once exceeded.
  matchScoreFill: { limit: 30, windowSec: 60 * 60 },
  report: { limit: 20, windowSec: 60 * 60 },
  appeal: { limit: 5, windowSec: 24 * 60 * 60 },
  invitation: { limit: 50, windowSec: 24 * 60 * 60 },
  // Each export reads every table about the user into memory.
  dataExport: { limit: 3, windowSec: 60 * 60 },
  // Public contact form (/contact): per client address, per sender address, and a site-wide cap used when
  // the client address is unknown (no trusted proxy). Each message is stored and mailed to the team.
  contact: { limit: 5, windowSec: 60 * 60 },
  contactAddress: { limit: 5, windowSec: 24 * 60 * 60 },
  contactGlobal: { limit: 100, windowSec: 60 * 60 },
  // Staff-assisted account recovery, per administrator: a burst would mean a script or a compromised admin.
  staffRecovery: { limit: 10, windowSec: 60 * 60 },
  // Extra daily budgets for new or unverified accounts (see security/spam.ts), on top of the above.
  limitedPost: { limit: 10, windowSec: 24 * 60 * 60 },
  limitedMessage: { limit: 50, windowSec: 24 * 60 * 60 },
  limitedConnectionRequest: { limit: 10, windowSec: 24 * 60 * 60 },
  // New conversations with members who aren't connections.
  limitedConversation: { limit: 5, windowSec: 24 * 60 * 60 },
  // Browser error reports (POST /api/client-errors), per hashed client address; each page load sends
  // at most 10. The site-wide budget applies when the address is unknown (no trusted proxy).
  clientError: { limit: 30, windowSec: 10 * 60 },
  clientErrorGlobal: { limit: 300, windowSec: 10 * 60 },
  // CSP violation reports (POST /api/csp-report), per client address; one page view can trigger several.
  cspReport: { limit: 60, windowSec: 10 * 60 },
  // Site-wide cap used when the client address is unknown (no trusted proxy).
  cspReportGlobal: { limit: 600, windowSec: 10 * 60 },
} satisfies Record<string, RateRule>;

export type RateRuleName = keyof typeof RATE_RULES;

/**
 * Fixed-window counter stored in Postgres, so limits hold across server instances.
 * Returns the number of attempts in the current window, this one included; throws RateLimitError
 * once the limit is exceeded.
 */
export async function rateLimit(name: RateRuleName, subject: string, baseRule: RateRule = RATE_RULES[name]) {
  const rule = scaled(baseRule);
  const key = `${name}:${subject}`;
  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimit" ("key", "count", "windowStart")
    VALUES (${key}, 1, now())
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimit"."windowStart" < now() - make_interval(secs => ${rule.windowSec})
                     THEN 1 ELSE "RateLimit"."count" + 1 END,
      "windowStart" = CASE WHEN "RateLimit"."windowStart" < now() - make_interval(secs => ${rule.windowSec})
                     THEN now() ELSE "RateLimit"."windowStart" END
    RETURNING "count"`;
  const count = Number(rows[0]?.count ?? 1);
  if (count > rule.limit) throw new RateLimitError();
  return count;
}

/** Load/E2E test environments can scale limits up (never down) via RATE_LIMIT_MULTIPLIER. */
function scaled(rule: RateRule): RateRule {
  const multiplier = process.env.NODE_ENV === "test" ? Math.max(1, Number(process.env.RATE_LIMIT_MULTIPLIER) || 1) : 1;
  return { ...rule, limit: rule.limit * multiplier };
}

export type Backoff = { baseSec: number; maxSec: number };

// More doublings would exceed any sensible maxSec; capping them keeps power() finite.
const MAX_DOUBLINGS = 20;

/**
 * Consecutive-attempt counter with exponential backoff: the first `limit` attempts are
 * free; after that each attempt must wait baseSec * 2^(count - limit) seconds (capped at
 * maxSec) since the previous one, and attempts made while waiting are refused without
 * counting. The streak is forgotten after `windowSec` without attempts or on reset.
 * Returns the attempts left before the backoff starts (negative once it has).
 */
export async function backoffLimit(name: RateRuleName, subject: string, backoff: Backoff, baseRule: RateRule = RATE_RULES[name]) {
  const rule = scaled(baseRule);
  const key = `${name}:${subject}`;
  // "windowStart" holds the time of the last counted attempt. A refused attempt changes nothing.
  const bump = () => db.$queryRaw<{ count: number }[]>`
    UPDATE "RateLimit" AS r SET
      "count" = CASE WHEN r."windowStart" < now() - make_interval(secs => ${rule.windowSec}) THEN 1
                     ELSE LEAST(r."count" + 1, ${rule.limit + MAX_DOUBLINGS}) END,
      "windowStart" = now()
    WHERE r."key" = ${key} AND NOT (r."count" >= ${rule.limit} AND r."windowStart" > now() - make_interval(secs =>
      LEAST(${backoff.maxSec}::float8, ${backoff.baseSec}::float8 * power(2, LEAST(r."count" - ${rule.limit}, ${MAX_DOUBLINGS})))))
    RETURNING "count"`;
  let rows = await bump();
  if (!rows.length) {
    rows = await db.$queryRaw<{ count: number }[]>`
      INSERT INTO "RateLimit" ("key", "count", "windowStart") VALUES (${key}, 1, now())
      ON CONFLICT ("key") DO NOTHING RETURNING "count"`;
  }
  // Lost an insert race: the row now exists, so try once more before treating it as backoff.
  if (!rows.length) rows = await bump();
  const [row] = rows;
  if (!row) throw new RateLimitError();
  return rule.limit - Number(row.count);
}

/** Clears a counter (e.g. after a successful login). */
export async function resetRateLimit(name: RateRuleName, subject: string) {
  await db.rateLimit.deleteMany({ where: { key: `${name}:${subject}` } });
}

/** Deletes counters whose window has ended under every rule (run by a scheduled job). */
export async function purgeStaleRateLimits() {
  const longestSec = Math.max(...Object.values(RATE_RULES).map((r) => r.windowSec));
  const { count } = await db.rateLimit.deleteMany({ where: { windowStart: { lt: new Date(Date.now() - longestSec * 1000) } } });
  return { deleted: count };
}
