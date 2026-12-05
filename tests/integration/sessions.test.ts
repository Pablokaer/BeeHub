import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { env } from "@/server/env";
import { changePassword, createSession, revokeAllSessions, revokeOtherSessions, viewerFromSessionToken } from "@/server/auth/service";
import { setSiteRole, setUserSuspended } from "@/server/moderation";
import { createUser, resetDb, withRecentTwoFactor } from "../helpers";

const DAY = 86400_000;
const ago = (ms: number) => new Date(Date.now() - ms);

describe("sessions", () => {
  beforeEach(resetDb);

  describe("expiry", () => {
    it("starts with the idle timeout and lets the cookie live until the absolute cap", async () => {
      const u = await createUser();
      const s = await createSession(u.id);
      const row = await db.session.findUniqueOrThrow({ where: { id: s.id } });
      expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(env().SESSION_IDLE_DAYS * DAY);
      expect(s.cookieExpiresAt.getTime() - row.createdAt.getTime()).toBe(env().SESSION_TTL_DAYS * DAY);
    });

    it("ends a session left idle past its deadline", async () => {
      const u = await createUser();
      const s = await createSession(u.id);
      await db.session.update({ where: { id: s.id }, data: { lastSeenAt: ago(8 * DAY), expiresAt: ago(DAY) } });
      expect(await viewerFromSessionToken(s.token)).toBeNull();
    });

    it("slides the idle deadline forward on activity", async () => {
      const u = await createUser();
      const s = await createSession(u.id);
      // Last used an hour ago, about to go idle.
      await db.session.update({ where: { id: s.id }, data: { lastSeenAt: ago(3600_000), expiresAt: new Date(Date.now() + 60_000) } });
      expect(await viewerFromSessionToken(s.token)).toMatchObject({ id: u.id });
      const row = await db.session.findUniqueOrThrow({ where: { id: s.id } });
      expect(row.lastSeenAt.getTime()).toBeGreaterThan(Date.now() - 5_000);
      expect(row.expiresAt.getTime()).toBe(row.lastSeenAt.getTime() + env().SESSION_IDLE_DAYS * DAY);
    });

    it("never slides past the absolute cap, however active", async () => {
      const u = await createUser();
      const s = await createSession(u.id);
      const createdAt = ago((env().SESSION_TTL_DAYS - 1) * DAY);
      await db.session.update({ where: { id: s.id }, data: { createdAt, lastSeenAt: ago(3600_000) } });
      expect(await viewerFromSessionToken(s.token)).not.toBeNull();
      const row = await db.session.findUniqueOrThrow({ where: { id: s.id } });
      expect(row.expiresAt.getTime()).toBe(createdAt.getTime() + env().SESSION_TTL_DAYS * DAY);

      // Once the cap passes, the session is gone even though it was just used.
      await db.session.update({ where: { id: s.id }, data: { expiresAt: ago(1000), lastSeenAt: ago(60_000) } });
      expect(await viewerFromSessionToken(s.token)).toBeNull();
    });
  });

  describe("rotation", () => {
    it("deletes the browser's previous session when a new one starts", async () => {
      const u = await createUser();
      const other = await createSession(u.id); // another device: untouched
      const first = await createSession(u.id);
      const second = await createSession(u.id, {}, { previousToken: first.token });
      expect(await viewerFromSessionToken(first.token)).toBeNull();
      expect(await viewerFromSessionToken(second.token)).toMatchObject({ id: u.id });
      expect(await viewerFromSessionToken(other.token)).toMatchObject({ id: u.id });
    });

    it("also ends another account's session when someone else signs in on the same browser", async () => {
      const a = await createUser();
      const b = await createUser();
      const sa = await createSession(a.id);
      const sb = await createSession(b.id, {}, { previousToken: sa.token });
      expect(await viewerFromSessionToken(sa.token)).toBeNull();
      expect(await viewerFromSessionToken(sb.token)).toMatchObject({ id: b.id });
    });

    it("revokes every other session, or all of them", async () => {
      const u = await createUser();
      const keep = await createSession(u.id);
      const drop = await createSession(u.id);
      const bystander = await createSession((await createUser()).id);
      await revokeOtherSessions(u.id, keep.id);
      expect(await viewerFromSessionToken(keep.token)).not.toBeNull();
      expect(await viewerFromSessionToken(drop.token)).toBeNull();
      await revokeOtherSessions(u.id, null);
      expect(await viewerFromSessionToken(keep.token)).toBeNull();
      expect(await viewerFromSessionToken(bystander.token)).not.toBeNull();
    });
  });

  describe("revocation on credential and privilege changes", () => {
    it("keeps only the current session after a password change", async () => {
      const u = await createUser();
      const current = await createSession(u.id);
      const other = await createSession(u.id);
      await changePassword(u, "correct horse battery", "another good password", current.id);
      expect(await viewerFromSessionToken(current.token)).not.toBeNull();
      expect(await viewerFromSessionToken(other.token)).toBeNull();
    });

    it("keeps the second-factor mark on a session that replaces the browser's previous one", async () => {
      const u = await createUser();
      const first = await createSession(u.id);
      const second = await createSession(u.id, {}, { previousToken: first.token, twoFactorVerified: true });
      expect(await viewerFromSessionToken(first.token)).toBeNull();
      expect((await db.session.findUniqueOrThrow({ where: { id: second.id } })).twoFactorVerifiedAt).toBeInstanceOf(Date);
    });

    it("signs a member out everywhere when an admin changes their role", async () => {
      const admin = withRecentTwoFactor(await createUser({ role: "ADMIN" }));
      const u = await createUser();
      const s1 = await createSession(u.id);
      const s2 = await createSession(u.id);
      await setSiteRole(admin, u.id, "MODERATOR");
      expect(await db.user.findUniqueOrThrow({ where: { id: u.id }, select: { role: true } })).toEqual({ role: "MODERATOR" });
      expect(await viewerFromSessionToken(s1.token)).toBeNull();
      expect(await viewerFromSessionToken(s2.token)).toBeNull();
      expect(await db.auditLog.findFirstOrThrow({ where: { action: "moderation.role_changed" } })).toMatchObject({
        actorId: admin.id, entityId: u.id, metadata: { from: "USER", to: "MODERATOR" },
      });

      // Demotion revokes too.
      const s3 = await createSession(u.id);
      await setSiteRole(admin, u.id, "USER");
      expect(await viewerFromSessionToken(s3.token)).toBeNull();
    });

    it("only lets admins with a recent second factor change site roles, and never their own", async () => {
      const admin = withRecentTwoFactor(await createUser({ role: "ADMIN" }));
      const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
      const u = await createUser();
      await expect(setSiteRole({ ...admin, twoFactorVerifiedAt: null }, u.id, "ADMIN")).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
      await expect(setSiteRole(mod, u.id, "ADMIN")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(setSiteRole(u, u.id, "ADMIN")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(setSiteRole(admin, admin.id, "USER")).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await db.user.findUniqueOrThrow({ where: { id: u.id }, select: { role: true } })).toEqual({ role: "USER" });
    });

    it("signs a member out everywhere when suspended", async () => {
      const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
      const u = await createUser();
      const s = await createSession(u.id);
      await setUserSuspended(mod, u.id, true);
      expect(await db.session.count({ where: { userId: u.id } })).toBe(0);
      // Restoring the account doesn't bring the session back.
      await setUserSuspended(mod, u.id, false);
      expect(await viewerFromSessionToken(s.token)).toBeNull();
    });
  });
  describe("sign out everyone (incident response)", () => {
    it("deletes every session, staff included, and audits it once with the count, reason and operator", async () => {
      const admin = await createUser({ role: "ADMIN" });
      const ana = await createUser();
      const bob = await createUser();
      const sessions = [await createSession(admin.id), await createSession(ana.id), await createSession(ana.id), await createSession(bob.id)];

      expect(await revokeAllSessions({ reason: "  INC-1: session store exposed  ", operator: "on-call" })).toBe(4);

      expect(await db.session.count()).toBe(0);
      for (const s of sessions) expect(await viewerFromSessionToken(s.token)).toBeNull();
      const entries = await db.auditLog.findMany({ where: { action: "auth.sessions_revoked_all" } });
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorId: null,
        entityType: "Session",
        requestId: null,
        metadata: { count: 4, reason: "INC-1: session store exposed", operator: "on-call" },
      });
    });

    it("lets members sign in again afterwards", async () => {
      const u = await createUser();
      await createSession(u.id);
      await revokeAllSessions({ reason: "drill", operator: "on-call" });
      const fresh = await createSession(u.id);
      expect(await viewerFromSessionToken(fresh.token)).toMatchObject({ id: u.id });
    });

    it("refuses to run without a reason or an operator, and then deletes nothing", async () => {
      const u = await createUser();
      await createSession(u.id);
      await expect(revokeAllSessions({ reason: "  ", operator: "on-call" })).rejects.toMatchObject({ code: "VALIDATION" });
      await expect(revokeAllSessions({ reason: "drill", operator: "" })).rejects.toMatchObject({ code: "VALIDATION" });
      expect(await db.session.count()).toBe(1);
      expect(await db.auditLog.count({ where: { action: "auth.sessions_revoked_all" } })).toBe(0);
    });
  });
});
