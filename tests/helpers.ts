import { db } from "@/server/db";
import { eraseAccount, requestAccountDeletion, signup } from "@/server/auth/service";
import type { Actor } from "@/server/auth/types";
import { updateProfile } from "@/server/profiles";
import { drainJobs as drain } from "@/server/jobs/runner";

let seq = 0;

/** Truncates every application table (keeps the migration history). */
export async function resetDb() {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(", ");
  await db.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export type TestUser = Actor & { email: string };

export async function createUser(opts: { name?: string; username?: string; verified?: boolean; role?: "USER" | "MODERATOR" | "ADMIN" } = {}): Promise<TestUser> {
  seq += 1;
  const username = opts.username ?? `user${seq}-${Math.random().toString(36).slice(2, 7)}`;
  const u = await signup(
    { ageConfirmed: true, displayName: opts.name ?? `User ${seq}`, username, email: `${username}@example.test`, password: "correct horse battery" },
    { ip: `10.0.${seq % 250}.${(seq * 7) % 250}` },
  );
  if (!u) throw new Error(`createUser: ${username}@example.test is already registered`);
  const updated = await db.user.update({
    where: { id: u.id },
    data: { emailVerifiedAt: opts.verified === false ? null : new Date(), role: opts.role ?? "USER" },
  });
  if (opts.verified !== false) {
    // The fixture marks the address verified directly, so the verification email signup queued is moot:
    // drop it, so tests only see the jobs and emails they cause.
    const outbox = await db.emailOutbox.findMany({ where: { userId: u.id, kind: "verify-email" }, select: { id: true } });
    await db.job.deleteMany({ where: { dedupeKey: { in: outbox.map((o) => `send-email:${o.id}`) } } });
    await db.emailOutbox.deleteMany({ where: { id: { in: outbox.map((o) => o.id) } } });
  }
  return { id: updated.id, username: updated.username, role: updated.role, status: updated.status, emailVerified: !!updated.emailVerifiedAt, email: updated.email };
}

export async function setSkills(actor: Actor, skills: string[], extra: Partial<Parameters<typeof updateProfile>[1]> = {}) {
  const p = await db.profile.findUniqueOrThrow({ where: { userId: actor.id } });
  await updateProfile(actor, {
    displayName: p.displayName,
    languages: [],
    links: [],
    availability: [],
    preferredWorkModes: [],
    preferredCollabs: [],
    skills,
    interests: [],
    ...extra,
  });
}

/** Runs every due background job, as the worker would (notifications from posts, mentions, matching). */
export async function drainJobs() {
  return drain({ workerId: "test" });
}

/** A staff actor whose session entered a second factor just now (what staff tools require, SEC-09). */
export const withRecentTwoFactor = <T extends Actor>(u: T): T => ({ ...u, twoFactorVerifiedAt: new Date() });

export const viewerOf = (u: TestUser) => ({ ...u, displayName: u.username, avatarKey: null, avatarArt: null, headline: null, twoFactorEnabled: false });

/** Deletes the account and erases it at once, as the `erase-deleted-accounts` task does when the grace period ends. */
export async function deleteAccountNow(actor: Actor, password: string) {
  const { scheduledFor } = await requestAccountDeletion(actor, password);
  if (!(await eraseAccount(actor.id, scheduledFor))) throw new Error("account was not erased");
}
