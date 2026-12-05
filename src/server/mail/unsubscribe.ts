import "server-only";
import { NotificationType } from "@/generated/prisma/enums";
import { audit } from "../audit";
import { db } from "../db";
import { verifyUnsubscribeToken, type UnsubscribeScope } from "./unsubscribe-token";

export type UnsubscribeResult = { ok: true; scope: UnsubscribeScope } | { ok: false };

const ALL_TYPES = Object.values(NotificationType);

/**
 * One-click unsubscribe (RFC 8058): turns email off for the token's user and scope. Needs no session
 * and no origin check, because the signed token is the authorization and can only turn email off.
 * Idempotent: repeating it changes nothing and still succeeds. In-app notifications are kept.
 *
 * Notifications already waiting for a digest (QUEUED, claimed or not) are cancelled too, so no
 * further email about that scope goes out, not even the next digest.
 */
export async function unsubscribeWithToken(token: unknown): Promise<UnsubscribeResult> {
  const claim = verifyUnsubscribeToken(token);
  if (!claim) return { ok: false };
  const { userId, scope } = claim;
  const types = scope === "ALL" ? ALL_TYPES : [scope];
  const changed = await db.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user || user.status === "DELETED") return null;
    const existing = await tx.notificationPreference.findMany({ where: { userId, type: { in: types }, email: true }, select: { type: true } });
    // A missing row means the default (email off), so only rows with email on need changing.
    await tx.notificationPreference.updateMany({ where: { userId, type: { in: types }, email: true }, data: { email: false } });
    const { count: cancelled } = await tx.notification.updateMany({
      where: { userId, type: { in: types }, emailStatus: "QUEUED" },
      data: { emailStatus: "CANCELLED" },
    });
    return { types: existing.map((e) => e.type), cancelled };
  });
  if (changed === null) return { ok: false };
  if (changed.types.length > 0 || changed.cancelled > 0) {
    await audit({
      actorId: userId,
      action: "notifications.email_unsubscribed",
      entityType: "User",
      entityId: userId,
      metadata: { scope, types: changed.types, cancelled: changed.cancelled, via: "unsubscribe-link" },
    });
  }
  return { ok: true, scope };
}
