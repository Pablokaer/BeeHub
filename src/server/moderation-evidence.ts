import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { ReportTarget } from "@/generated/prisma/enums";
import { db } from "./db";
import { logger } from "./logger";

/**
 * Moderation evidence (MOD-02). When a report is filed, a copy of the reported content is stored
 * on the report (`Report.evidence`), so a decision keeps its evidence after the content is edited,
 * deleted by its author, erased with the account or removed by a moderator (a removed private
 * message is still deleted: participants never see it again, and the copy lives only here).
 * Evidence is visible to staff only, through the moderation queue, and is cleared
 * `REPORT_EVIDENCE_RETENTION_DAYS` after the report is resolved; open reports keep it.
 */

/** Evidence is kept this long after its report is resolved (dismissed or actioned). */
export const REPORT_EVIDENCE_RETENTION_DAYS = 180;
/** Longest text kept per field; longer bodies are cut. */
export const EVIDENCE_TEXT_MAX = 10_000;
/** Reports cleared per statement. */
const PURGE_BATCH_SIZE = 1000;
const DAY_MS = 86_400_000;

export type ReportEvidence = {
  /** When the copy was taken (ISO). */
  capturedAt: string;
  /** Who wrote or owns the content, as they were at capture time. */
  authorId: string | null;
  authorUsername: string | null;
  title: string | null;
  body: string | null;
  /** When the content was created (ISO), if known. */
  contentCreatedAt: string | null;
  /** The content's status at capture time. */
  status: string | null;
  /** Messages only: the conversation it was sent in. */
  conversationId?: string;
};

/** Cuts at `EVIDENCE_TEXT_MAX` UTF-16 units without splitting a surrogate pair (jsonb rejects a lone surrogate). */
function cut(s: string | null | undefined) {
  if (s == null) return null;
  const t = s.slice(0, EVIDENCE_TEXT_MAX);
  return /[\uD800-\uDBFF]$/.test(t) ? t.slice(0, -1) : t;
}
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/** Copies the reported content as it is now. Null when the target no longer exists. */
export async function captureEvidence(type: ReportTarget, id: string, now = new Date()): Promise<ReportEvidence | null> {
  const capturedAt = now.toISOString();
  switch (type) {
    case "USER": {
      const u = await db.user.findUnique({ where: { id }, select: { username: true, status: true, createdAt: true, profile: { select: { displayName: true, headline: true, bio: true } } } });
      if (!u) return null;
      const body = [u.profile?.headline, u.profile?.bio].filter(Boolean).join("\n\n") || null;
      return { capturedAt, authorId: id, authorUsername: u.username, title: u.profile?.displayName ?? u.username, body: cut(body), contentCreatedAt: iso(u.createdAt), status: u.status };
    }
    case "POST": {
      const p = await db.post.findUnique({ where: { id }, select: { authorId: true, body: true, linkUrl: true, status: true, createdAt: true, author: { select: { username: true } } } });
      if (!p) return null;
      const body = [p.body, p.linkUrl].filter(Boolean).join("\n\n") || null;
      return { capturedAt, authorId: p.authorId, authorUsername: p.author.username, title: null, body: cut(body), contentCreatedAt: iso(p.createdAt), status: p.status };
    }
    case "COMMENT": {
      const c = await db.comment.findUnique({ where: { id }, select: { authorId: true, body: true, status: true, createdAt: true, author: { select: { username: true } } } });
      if (!c) return null;
      return { capturedAt, authorId: c.authorId, authorUsername: c.author.username, title: null, body: cut(c.body), contentCreatedAt: iso(c.createdAt), status: c.status };
    }
    case "PROJECT": {
      const p = await db.project.findUnique({ where: { id }, select: { name: true, summary: true, description: true, status: true, createdAt: true, createdById: true, createdBy: { select: { username: true } } } });
      if (!p) return null;
      const body = [p.summary, p.description].filter(Boolean).join("\n\n") || null;
      return { capturedAt, authorId: p.createdById, authorUsername: p.createdBy?.username ?? null, title: p.name, body: cut(body), contentCreatedAt: iso(p.createdAt), status: p.status };
    }
    case "ORGANIZATION": {
      const o = await db.organization.findUnique({ where: { id }, select: { name: true, tagline: true, status: true, createdAt: true, createdById: true, createdBy: { select: { username: true } } } });
      if (!o) return null;
      return { capturedAt, authorId: o.createdById, authorUsername: o.createdBy?.username ?? null, title: o.name, body: cut(o.tagline), contentCreatedAt: iso(o.createdAt), status: o.status };
    }
    case "OPPORTUNITY": {
      const o = await db.opportunity.findUnique({ where: { id }, select: { title: true, description: true, status: true, createdAt: true, createdById: true, createdBy: { select: { username: true } } } });
      if (!o) return null;
      return { capturedAt, authorId: o.createdById, authorUsername: o.createdBy?.username ?? null, title: o.title, body: cut(o.description), contentCreatedAt: iso(o.createdAt), status: o.status };
    }
    case "MESSAGE": {
      const m = await db.message.findUnique({ where: { id }, select: { senderId: true, body: true, createdAt: true, conversationId: true, sender: { select: { username: true } } } });
      if (!m) return null;
      return { capturedAt, authorId: m.senderId, authorUsername: m.sender.username, title: null, body: cut(m.body), contentCreatedAt: iso(m.createdAt), status: "PUBLISHED", conversationId: m.conversationId };
    }
  }
}

/**
 * Stores a copy of the target on its open reports that have none yet (reports filed before
 * evidence was kept). Called before a moderation decision changes or deletes the content.
 */
export async function captureMissingEvidence(type: ReportTarget, id: string) {
  const missing = await db.report.count({ where: { targetType: type, targetId: id, status: "OPEN", evidence: { equals: Prisma.DbNull } } });
  if (missing === 0) return;
  const evidence = await captureEvidence(type, id);
  if (!evidence) return;
  await db.report.updateMany({ where: { targetType: type, targetId: id, status: "OPEN", evidence: { equals: Prisma.DbNull } }, data: { evidence } });
}

/** Reads a report's stored evidence (null when none was kept or it was purged). */
export function readEvidence(value: unknown): ReportEvidence | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const e = value as Partial<ReportEvidence>;
  return typeof e.capturedAt === "string" ? (e as ReportEvidence) : null;
}

/**
 * Clears the evidence of reports resolved more than `days` ago (the report itself, its reason and
 * decision stay). Open reports are never touched. Idempotent; clears in batches of `batchSize`.
 */
export async function purgeReportEvidence({ now = new Date(), days = REPORT_EVIDENCE_RETENTION_DAYS, batchSize = PURGE_BATCH_SIZE }: { now?: Date; days?: number; batchSize?: number } = {}) {
  const before = new Date(now.getTime() - days * DAY_MS);
  let cleared = 0;
  for (;;) {
    const count = await db.$executeRaw`
      UPDATE "Report" SET evidence = NULL WHERE id IN (
        SELECT id FROM "Report" WHERE evidence IS NOT NULL AND status <> 'OPEN' AND "resolvedAt" < ${before} LIMIT ${batchSize})`;
    cleared += count;
    if (count < batchSize) break;
  }
  logger.info("retention.purged", { table: "Report", column: "evidence", days, cleared });
  return { cleared };
}
