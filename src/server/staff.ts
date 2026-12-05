import "server-only";
import type { SiteRole } from "@/generated/prisma/enums";
import { db } from "./db";
import { audit } from "./audit";
import { ConflictError, ForbiddenError, NotFoundError, StepUpRequiredError, ValidationError } from "./errors";
import { hasRecentTwoFactor, type Actor } from "./auth/types";
import { lockCredentials, revokeOtherSessions } from "./auth/service";
import { setSiteRole } from "./moderation";

/**
 * Site staff management: the moderation console's "Staff" page (ADMIN only, with a recent second
 * factor like every staff power) and the one-time bootstrap of the first ADMIN from the command line
 * (scripts/admin/bootstrap.ts). Every role change goes through `setSiteRole`, which audits it and
 * revokes the member's sessions; the bootstrap does the same with no actor ("system").
 */

function assertAdmin(actor: Actor) {
  if (actor.role !== "ADMIN") throw new ForbiddenError();
  if (!hasRecentTwoFactor(actor)) throw new StepUpRequiredError();
}

/** Current MODERATORs and ADMINs (deleted accounts excluded), admins first. */
export async function listStaff(actor: Actor) {
  assertAdmin(actor);
  return db.user.findMany({
    where: { role: { in: ["ADMIN", "MODERATOR"] }, status: { not: "DELETED" } },
    orderBy: [{ role: "desc" }, { username: "asc" }], // enum order: ADMIN, then MODERATOR
    take: 200,
    select: {
      id: true, username: true, role: true, status: true, lastLoginAt: true,
      profile: { select: { displayName: true } },
      twoFactor: { select: { enabledAt: true } },
    },
  });
}

export type StaffRow = Awaited<ReturnType<typeof listStaff>>[number];

const ROLES: readonly SiteRole[] = ["USER", "MODERATOR", "ADMIN"];

export function parseSiteRole(raw: string): SiteRole {
  if (!(ROLES as readonly string[]).includes(raw)) throw new ValidationError("Unknown role.");
  return raw as SiteRole;
}

/**
 * Grants or withdraws a staff role by username (the Staff page's form). Only active members with a
 * verified email can be appointed; any non-deleted account can be demoted back to USER.
 */
export async function changeStaffRole(actor: Actor, rawUsername: string, role: SiteRole) {
  assertAdmin(actor);
  const username = rawUsername.trim().replace(/^@/, "");
  if (!username) throw new ValidationError("Enter a username.");
  const target = await db.user.findUnique({ where: { username }, select: { id: true, status: true, emailVerifiedAt: true } });
  if (!target || target.status === "DELETED") throw new NotFoundError("No member with that username.");
  if (role !== "USER" && (target.status !== "ACTIVE" || !target.emailVerifiedAt)) {
    throw new ValidationError("Only active members with a verified email can be appointed.");
  }
  await setSiteRole(actor, target.id, role);
  return target.id;
}

// Serializes concurrent bootstraps, so two runs can't both see "no admin yet".
const BOOTSTRAP_LOCK = "admin-bootstrap";

/**
 * Promotes an existing, verified, active account to ADMIN, only while no ADMIN exists (suspended or
 * deactivated admins count: restore them instead). Audited as `moderation.role_changed` with no
 * actor, and every session of the account is revoked so the role applies from a fresh sign-in.
 * Run from the command line only: `npm run admin:bootstrap -- <email>`.
 */
export async function bootstrapFirstAdmin(rawEmail: string) {
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new ValidationError("Pass the email address of an existing account.");
  const result = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${BOOTSTRAP_LOCK}))`;
    const admins = await tx.user.count({ where: { role: "ADMIN", status: { not: "DELETED" } } });
    if (admins > 0) throw new ConflictError("An admin already exists. Admins manage staff roles in the moderation console (/moderation/staff).");
    const user = await tx.user.findUnique({ where: { email }, select: { id: true, username: true, role: true, status: true, emailVerifiedAt: true } });
    if (!user || user.status === "DELETED") throw new NotFoundError("No account with that email. Sign up first, then run this again.");
    if (user.status !== "ACTIVE") throw new ValidationError("That account is not active.");
    if (!user.emailVerifiedAt) throw new ValidationError("That account has not verified its email yet.");
    await lockCredentials(tx, user.id);
    await tx.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
    await revokeOtherSessions(user.id, null, tx);
    await audit(
      { actorId: null, action: "moderation.role_changed", entityType: "User", entityId: user.id, metadata: { from: user.role, to: "ADMIN", via: "bootstrap" }, requestId: null, userAgent: null },
      tx,
    );
    return { id: user.id, username: user.username, from: user.role };
  });
  return result;
}
