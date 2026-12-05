import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createSession, viewerFromSessionToken } from "@/server/auth/service";
import { bootstrapFirstAdmin, changeStaffRole, listStaff, parseSiteRole } from "@/server/staff";
import { createUser, resetDb, withRecentTwoFactor } from "../helpers";

const roleOf = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id }, select: { role: true } })).role;

describe("staff", () => {
  beforeEach(resetDb);

  describe("bootstrapFirstAdmin (npm run admin:bootstrap)", () => {
    it("promotes a verified account once, audited as the system, and signs it out everywhere", async () => {
      const u = await createUser({ username: "founder" });
      const s = await createSession(u.id);
      const r = await bootstrapFirstAdmin("  FOUNDER@example.test ");
      expect(r).toEqual({ id: u.id, username: "founder", from: "USER" });
      expect(await roleOf(u.id)).toBe("ADMIN");
      expect(await viewerFromSessionToken(s.token)).toBeNull();
      expect(await db.auditLog.findFirstOrThrow({ where: { action: "moderation.role_changed" } })).toMatchObject({
        actorId: null, entityType: "User", entityId: u.id, metadata: { from: "USER", to: "ADMIN", via: "bootstrap" },
      });

      // Bootstrap only: once an admin exists, the CLI refuses and changes nothing.
      const other = await createUser();
      await expect(bootstrapFirstAdmin(other.email)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await roleOf(other.id)).toBe("USER");
      expect(await db.auditLog.count({ where: { action: "moderation.role_changed" } })).toBe(1);
    });

    it("counts suspended admins as existing admins", async () => {
      const admin = await createUser({ role: "ADMIN" });
      await db.user.update({ where: { id: admin.id }, data: { status: "SUSPENDED" } });
      const u = await createUser();
      await expect(bootstrapFirstAdmin(u.email)).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("refuses unknown, unverified, inactive and malformed accounts", async () => {
      await expect(bootstrapFirstAdmin("nobody@example.test")).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(bootstrapFirstAdmin("not-an-email")).rejects.toMatchObject({ code: "VALIDATION" });
      const unverified = await createUser({ verified: false });
      await expect(bootstrapFirstAdmin(unverified.email)).rejects.toMatchObject({ code: "VALIDATION" });
      const suspended = await createUser();
      await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });
      await expect(bootstrapFirstAdmin(suspended.email)).rejects.toMatchObject({ code: "VALIDATION" });
      expect(await db.user.count({ where: { role: "ADMIN" } })).toBe(0);
      expect(await db.auditLog.count({ where: { action: "moderation.role_changed" } })).toBe(0);
    });

    it("creates exactly one admin when two runs race", async () => {
      const [a, b] = await Promise.all([createUser(), createUser()]);
      const results = await Promise.allSettled([bootstrapFirstAdmin(a.email), bootstrapFirstAdmin(b.email)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await db.user.count({ where: { role: "ADMIN" } })).toBe(1);
    });
  });

  describe("Staff page (changeStaffRole, listStaff)", () => {
    it("lets an admin appoint and remove moderators and admins by username, through setSiteRole", async () => {
      const admin = withRecentTwoFactor(await createUser({ role: "ADMIN", username: "boss" }));
      const u = await createUser({ username: "helper" });
      const s = await createSession(u.id);

      await changeStaffRole(admin, "@helper", "MODERATOR");
      expect(await roleOf(u.id)).toBe("MODERATOR");
      expect(await viewerFromSessionToken(s.token)).toBeNull();
      expect((await listStaff(admin)).map((r) => [r.username, r.role])).toEqual([["boss", "ADMIN"], ["helper", "MODERATOR"]]);

      await changeStaffRole(admin, "helper", "ADMIN");
      expect(await roleOf(u.id)).toBe("ADMIN");
      await changeStaffRole(admin, "HELPER", "USER");
      expect(await roleOf(u.id)).toBe("USER");
      expect((await listStaff(admin)).map((r) => r.username)).toEqual(["boss"]);

      const log = await db.auditLog.findMany({ where: { action: "moderation.role_changed" }, orderBy: { createdAt: "asc" }, select: { actorId: true, metadata: true } });
      expect(log).toEqual([
        { actorId: admin.id, metadata: { from: "USER", to: "MODERATOR" } },
        { actorId: admin.id, metadata: { from: "MODERATOR", to: "ADMIN" } },
        { actorId: admin.id, metadata: { from: "ADMIN", to: "USER" } },
      ]);
    });

    it("is for admins with a recent second factor only, and never changes one's own role", async () => {
      const admin = withRecentTwoFactor(await createUser({ role: "ADMIN" }));
      const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
      const u = await createUser();
      await expect(listStaff(mod)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(listStaff(u)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(listStaff({ ...admin, twoFactorVerifiedAt: null })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
      await expect(changeStaffRole(mod, u.username, "MODERATOR")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(changeStaffRole(u, u.username, "ADMIN")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(changeStaffRole({ ...admin, twoFactorVerifiedAt: null }, u.username, "MODERATOR")).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
      await expect(changeStaffRole(admin, admin.username, "USER")).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await roleOf(u.id)).toBe("USER");
      expect(await roleOf(admin.id)).toBe("ADMIN");
    });

    it("appoints only active, verified members, but can always demote", async () => {
      const admin = withRecentTwoFactor(await createUser({ role: "ADMIN" }));
      const unverified = await createUser({ verified: false });
      await expect(changeStaffRole(admin, unverified.username, "MODERATOR")).rejects.toMatchObject({ code: "VALIDATION" });
      const suspendedMod = await createUser({ role: "MODERATOR" });
      await db.user.update({ where: { id: suspendedMod.id }, data: { status: "SUSPENDED" } });
      await expect(changeStaffRole(admin, suspendedMod.username, "ADMIN")).rejects.toMatchObject({ code: "VALIDATION" });
      await changeStaffRole(admin, suspendedMod.username, "USER");
      expect(await roleOf(suspendedMod.id)).toBe("USER");
      await expect(changeStaffRole(admin, "nobody-here", "MODERATOR")).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(changeStaffRole(admin, "  ", "MODERATOR")).rejects.toMatchObject({ code: "VALIDATION" });
    });

    it("parses only known roles", () => {
      expect(parseSiteRole("MODERATOR")).toBe("MODERATOR");
      expect(() => parseSiteRole("OWNER")).toThrow();
    });
  });
});
