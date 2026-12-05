import "server-only";
import { db } from "../db";

/** Expired sessions and spent tokens are kept this long before deletion (for support and debugging). */
export const AUTH_PURGE_MARGIN_MS = 24 * 60 * 60_000;

/**
 * Deletes sessions that expired, and verification or password reset tokens that expired or were
 * used, more than `marginMs` ago. A session or token that can still be used (not expired, and for
 * tokens not used) is never touched: sign-in and token checks already reject everything deleted here.
 */
export async function purgeExpiredAuth(now = new Date(), marginMs = AUTH_PURGE_MARGIN_MS) {
  const cutoff = new Date(now.getTime() - marginMs);
  const sessions = await db.session.deleteMany({ where: { expiresAt: { lt: cutoff } } });
  const tokens = await db.authToken.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] } });
  return { sessions: sessions.count, tokens: tokens.count };
}
