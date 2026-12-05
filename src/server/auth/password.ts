import "server-only";
import { db } from "../db";
import { UnauthenticatedError, ValidationError } from "../errors";
import { verifyPassword } from "../security/crypto";
import { rateLimit } from "../security/rate-limit";
import type { Actor } from "./types";

/** Re-authentication for sensitive account changes: the current password, rate-limited per account. */
export async function requirePassword(actor: Actor, password: string) {
  await rateLimit("login", `sensitive-account|${actor.id}`);
  const user = await db.user.findUnique({ where: { id: actor.id }, select: { passwordHash: true } });
  if (!user) throw new UnauthenticatedError();
  if (!(await verifyPassword(password, user.passwordHash))) {
    throw new ValidationError("Please check the highlighted fields.", { currentPassword: "Incorrect password" });
  }
}
