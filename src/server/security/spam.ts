import "server-only";
import { createHash } from "node:crypto";
import { tokenize } from "@/lib/text";
import { db } from "../db";
import { audit } from "../audit";
import { captureEvidence } from "../moderation-evidence";
import { logger } from "../logger";
import { ConflictError, RateLimitError, ValidationError } from "../errors";
import { isStaff, type Actor } from "../auth/types";
import { RATE_RULES, rateLimit, type RateRuleName } from "./rate-limit";

/**
 * Anti-spam and trust-and-safety limits for user-written content.
 *
 * - New (younger than NEW_ACCOUNT_DAYS) or unverified accounts are "limited": a daily budget of
 *   posts, messages, connection requests and conversations with non-connections, and tighter
 *   link and mention caps.
 * - Every post, comment and message is held to link and mention caps.
 * - Repeating a post within DUPLICATE_POST_WINDOW_SEC is refused (hash of the normalized body).
 * - A simple score (links, mentions, repeated text, account trust) files an automatic SPAM report
 *   into the moderation queue once it reaches SPAM_REPORT_THRESHOLD, at most one open per author.
 *   The content still publishes.
 */

export const NEW_ACCOUNT_DAYS = 7;

export const CONTENT_CAPS = {
  established: { links: 10, mentions: 20 },
  limited: { links: 2, mentions: 5 },
} as const;

/** An identical post by the same author within this window is refused. */
export const DUPLICATE_POST_WINDOW_SEC = 60 * 60;
/** Earlier copies of a post or message within this window count towards the spam score. */
export const DUPLICATE_SCORE_WINDOW_SEC = 24 * 60 * 60;
/** Shorter texts ("thanks!", "ok") are too common to count as duplicates of each other. */
export const DUPLICATE_MIN_LENGTH = 20;
export const SPAM_REPORT_THRESHOLD = 3;
/** Human-readable prefix of automatic reports' details; `Report.automatic` is the reliable marker. */
export const AUTO_REPORT_PREFIX = "Automatic spam check";

/** Extra daily budgets for limited accounts, on top of the limits every account has. */
const LIMITED_RULE: Record<"post" | "message" | "connectionRequest" | "conversation", RateRuleName> = {
  post: "limitedPost",
  message: "limitedMessage",
  connectionRequest: "limitedConnectionRequest",
  conversation: "limitedConversation",
};

export type AccountTrust = { limited: boolean; isNew: boolean; unverified: boolean };

/** Staff are never limited; everyone else is while the account is new or the email unverified. */
export async function accountTrust(actor: Pick<Actor, "id" | "role">): Promise<AccountTrust> {
  if (isStaff(actor)) return { limited: false, isNew: false, unverified: false };
  const u = await db.user.findUnique({ where: { id: actor.id }, select: { createdAt: true, emailVerifiedAt: true } });
  const isNew = !u || Date.now() - u.createdAt.getTime() < NEW_ACCOUNT_DAYS * 86_400_000;
  const unverified = !u?.emailVerifiedAt;
  return { limited: isNew || unverified, isNew, unverified };
}

/** Spends the limited-account daily budget for an action (no-op for established accounts). */
export async function limitedAccountRateLimit(trust: AccountTrust, action: keyof typeof LIMITED_RULE, actorId: string) {
  if (!trust.limited) return;
  try {
    await rateLimit(LIMITED_RULE[action], actorId);
  } catch (e) {
    if (e instanceof RateLimitError) {
      throw new RateLimitError(`New and unverified accounts can only ${LIMITED_WHAT[action]} a day for now. Please try again tomorrow.`);
    }
    throw e;
  }
}

const LIMITED_WHAT: Record<keyof typeof LIMITED_RULE, string> = {
  post: `publish ${RATE_RULES.limitedPost.limit} posts`,
  message: `send ${RATE_RULES.limitedMessage.limit} messages`,
  connectionRequest: `send ${RATE_RULES.limitedConnectionRequest.limit} connection requests`,
  conversation: `start ${RATE_RULES.limitedConversation.limit} conversations with members who aren't connections`,
};

export type ContentSignals = { links: number; mentions: number };

/** Distinct links (plus an attached link URL) and distinct @mentions in a text. */
export function contentSignals(body: string, extraLinks: (string | null | undefined)[] = []): ContentSignals {
  const links = new Set<string>();
  const mentions = new Set<string>();
  for (const t of tokenize(body)) {
    if (t.kind === "link") links.add(t.href.toLowerCase());
    else if (t.kind === "mention") mentions.add(t.handle.toLowerCase());
  }
  for (const l of extraLinks) if (l) links.add(l.trim().toLowerCase());
  return { links: links.size, mentions: mentions.size };
}

/** Throws a ValidationError when a text has more links or mentions than the account may use. */
export function assertContentCaps(trust: AccountTrust, signals: ContentSignals, noun: "post" | "comment" | "message") {
  const caps = trust.limited ? CONTENT_CAPS.limited : CONTENT_CAPS.established;
  const who = trust.limited ? "New and unverified accounts" : "You";
  if (signals.links > caps.links) {
    throw new ValidationError(`${who} can include at most ${caps.links} links per ${noun}.`);
  }
  if (signals.mentions > caps.mentions) {
    throw new ValidationError(`${who} can mention at most ${caps.mentions} members, organizations or projects per ${noun}.`);
  }
}

/** Lowercased, whitespace-collapsed text, so trivial variations hash the same. */
export function normalizeForHash(body: string) {
  return body.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** SHA-256 of the normalized text, or null when it is too short to compare meaningfully. */
export function contentHash(body: string): string | null {
  const normalized = normalizeForHash(body);
  if (normalized.length < DUPLICATE_MIN_LENGTH) return null;
  return createHash("sha256").update(normalized).digest("hex");
}

const since = (sec: number) => new Date(Date.now() - sec * 1000);

/**
 * Refuses a post identical to one the author published in the last DUPLICATE_POST_WINDOW_SEC, and
 * returns how many copies they published in the longer score window.
 */
export async function checkDuplicatePost(authorId: string, hash: string | null) {
  if (!hash) return 0;
  const copies = await db.post.findMany({
    where: { authorId, contentHash: hash, status: { not: "DELETED" }, createdAt: { gte: since(DUPLICATE_SCORE_WINDOW_SEC) } },
    select: { createdAt: true },
  });
  const cutoff = since(DUPLICATE_POST_WINDOW_SEC);
  if (copies.some((c) => c.createdAt >= cutoff)) throw new ConflictError("You've just posted this. Try saying something new.");
  return copies.length;
}

/** How many other conversations the sender sent the same text to in the score window. */
export async function duplicateMessageCount(senderId: string, conversationId: string, hash: string | null) {
  if (!hash) return 0;
  const rows = await db.message.findMany({
    where: { senderId, contentHash: hash, conversationId: { not: conversationId }, createdAt: { gte: since(DUPLICATE_SCORE_WINDOW_SEC) } },
    distinct: ["conversationId"],
    select: { conversationId: true },
  });
  return rows.length;
}

export type SpamInput = ContentSignals & { duplicates: number; trust: AccountTrust };

/**
 * A simple additive score over content signals; see SPAM_REPORT_THRESHOLD. A limited account adds
 * one point, but only to content that already scores: account trust alone never flags anything.
 */
export function spamScore({ links, mentions, duplicates, trust }: SpamInput) {
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, reason: string) => {
    score += points;
    reasons.push(reason);
  };
  if (links >= 3) add(2, `${links} links`);
  else if (links >= 1) add(1, `${links} link${links === 1 ? "" : "s"}`);
  if (mentions >= 10) add(2, `${mentions} mentions`);
  else if (mentions >= 5) add(1, `${mentions} mentions`);
  if (duplicates >= 2) add(3, `same text ${duplicates} times in the last day`);
  else if (duplicates === 1) add(1, "same text once in the last day");
  if (score > 0 && trust.limited) add(1, trust.isNew ? "new account" : "unverified email");
  return { score, reasons };
}

/** Past this length, an open automatic report's details stop collecting further hits. */
const MAX_AUTO_DETAILS = 2000;

/**
 * Files an automatic SPAM report (`automatic: true`, no reporter) when the score reaches the threshold.
 * The queue holds at most one open automatic report per author: while one is open on their account or
 * any of their posts, a new hit on another target is appended to its details instead.
 * A new report keeps a copy of the flagged content as evidence, like a member's report.
 * Never throws: a failed flag must not lose the user's content.
 */
export async function flagIfSpam(target: { type: "POST" | "USER"; id: string }, authorId: string, input: SpamInput) {
  const { score, reasons } = spamScore(input);
  if (score < SPAM_REPORT_THRESHOLD) return null;
  const line = `(score ${score}): ${reasons.join(", ")}.`;
  try {
    const [open] = await db.$queryRaw<{ id: string; targetType: string; targetId: string; details: string | null }[]>`
      SELECT r."id", r."targetType"::text AS "targetType", r."targetId", r."details" FROM "Report" r
      WHERE r."automatic" AND r."reason" = 'SPAM' AND r."status" = 'OPEN'
        AND ((r."targetType" = 'USER' AND r."targetId" = ${authorId})
          OR (r."targetType" = 'POST' AND EXISTS (SELECT 1 FROM "Post" p WHERE p."id" = r."targetId" AND p."authorId" = ${authorId})))
      ORDER BY r."createdAt" ASC LIMIT 1`;
    if (open) {
      const sameTarget = open.targetType === target.type && open.targetId === target.id;
      const details = open.details ?? "";
      if (!sameTarget && details.length < MAX_AUTO_DETAILS && !details.includes(target.id)) {
        await db.report.update({ where: { id: open.id }, data: { details: `${details}\nAlso ${target.type} ${target.id} ${line}` } });
      }
      return { id: open.id };
    }
    // Same staff-only copy of the content as a member's report keeps (MOD-02).
    const evidence = await captureEvidence(target.type, target.id);
    const r = await db.report.create({
      data: { reporterId: null, automatic: true, targetType: target.type, targetId: target.id, reason: "SPAM", details: `${AUTO_REPORT_PREFIX} ${line}`, evidence: evidence ?? undefined },
    });
    await audit({ actorId: null, action: "report.auto_filed", entityType: "Report", entityId: r.id, metadata: { targetType: target.type, targetId: target.id, score, reasons } });
    return r;
  } catch (err) {
    logger.error("spam.flag_failed", { err, targetType: target.type, targetId: target.id });
    return null;
  }
}
