import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db, type Tx } from "./db";
import { logger } from "./logger";
import { currentContext } from "./observability/context";

export type AuditEntry = {
  actorId?: string | null | undefined;
  action: string; // e.g. "auth.login", "project.member.removed", "moderation.post.removed"
  entityType: string;
  entityId?: string | null | undefined;
  metadata?: Prisma.InputJsonValue | undefined;
  ip?: string | null | undefined;
  /** Defaults to the current request's id (the log context's, else its `x-request-id` header), if any. */
  requestId?: string | null | undefined;
  /** Defaults to the current request's `User-Agent` header, if any. */
  userAgent?: string | null | undefined;
};

// Same shape the proxy and load balancers use for `x-request-id`; anything else is dropped.
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;
const USER_AGENT_MAX = 300;

/** Request id and user agent of the request being handled; empty outside a request (jobs, scripts, tests). */
async function requestFields(): Promise<{ requestId: string | null; userAgent: string | null }> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    // Route handlers are not proxied: handleApi's id lives only in the log context.
    const id = currentContext().requestId ?? h.get("x-request-id");
    return { requestId: id && SAFE_REQUEST_ID.test(id) ? id : null, userAgent: h.get("user-agent") };
  } catch {
    return { requestId: null, userAgent: null };
  }
}

/**
 * Records an important administrative/security event (also emitted as a structured log line).
 * The table is append-only: entries can be redacted but not changed, and are deleted only by
 * retention once they are old enough (trigger in migration 20261204120000).
 *
 * Call it only from server actions, route handlers, services they call, and jobs. Never call it
 * during render or prerender, or inside "use cache": it reads `headers()`, which there would hang
 * or poison the route.
 */
export async function audit(entry: AuditEntry, tx: Tx = db) {
  logger.info("audit", { ...entry });
  const fromRequest = entry.requestId === undefined || entry.userAgent === undefined ? await requestFields() : null;
  const requestId = entry.requestId !== undefined ? entry.requestId : (fromRequest?.requestId ?? null);
  const userAgent = entry.userAgent !== undefined ? entry.userAgent : (fromRequest?.userAgent ?? null);
  await tx.auditLog.create({
    data: {
      actorId: entry.actorId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
      requestId: requestId && SAFE_REQUEST_ID.test(requestId) ? requestId : null,
      userAgent: userAgent?.slice(0, USER_AGENT_MAX) || null,
    },
  });
}
