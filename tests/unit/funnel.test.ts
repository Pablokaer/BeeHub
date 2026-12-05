import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildFunnelCohorts, funnelReport, isProfileComplete, recordFunnelEvent, startOfUtcWeek } from "@/server/funnel";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { at } from "@/lib/invariant";

vi.mock("@/server/db", () => ({ db: { funnelEvent: { createMany: vi.fn() }, $queryRaw: vi.fn() } }));
const actor = (role: "USER" | "MODERATOR" | "ADMIN", twoFactorVerifiedAt: Date | null = new Date()) => ({ id: "member-a", username: "ana", role, status: "ACTIVE" as const, emailVerified: true, twoFactorVerifiedAt });

beforeEach(() => vi.resetAllMocks());

describe("recording funnel events", () => {
  it("inserts first occurrences only", async () => {
    vi.mocked(db.funnelEvent.createMany).mockResolvedValue({ count: 1 });
    await recordFunnelEvent("member-a", "SIGNUP");
    expect(db.funnelEvent.createMany).toHaveBeenCalledWith({ data: [{ userId: "member-a", type: "SIGNUP" }], skipDuplicates: true });
  });

  it("logs a warning instead of failing when the insert fails", async () => {
    // Spy on the logger, not console: the test env sets LOG_LEVEL=error, which drops warn lines.
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    vi.mocked(db.funnelEvent.createMany).mockRejectedValue(new Error("db down"));
    await expect(recordFunnelEvent("member-a", "PROJECT_CREATED")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("funnel.record_failed", expect.objectContaining({ type: "PROJECT_CREATED" }));
    // No user identifier in the log line.
    expect(JSON.stringify(at(warn.mock.calls, 0)[1])).not.toContain("member-a");
    warn.mockRestore();
  });
});

describe("profile completeness rule", () => {
  const full = { headline: "Frontend dev", skills: ["React"], availability: ["OPEN_TO_COLLABORATE"], avatarKey: null, avatarArt: "bee-03" };
  it("needs a headline, a skill, availability and a picture", () => {
    expect(isProfileComplete(full)).toBe(true);
    expect(isProfileComplete({ ...full, avatarArt: null, avatarKey: "avatars/a.webp" })).toBe(true);
    expect(isProfileComplete({ ...full, headline: "" })).toBe(false);
    expect(isProfileComplete({ ...full, skills: [] })).toBe(false);
    expect(isProfileComplete({ ...full, availability: [] })).toBe(false);
    expect(isProfileComplete({ ...full, avatarArt: null })).toBe(false);
  });
});

describe("funnel report math", () => {
  it("starts weeks on Monday UTC", () => {
    expect(startOfUtcWeek(new Date("2026-12-02T12:00:00Z")).toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(startOfUtcWeek(new Date("2026-11-30T00:00:00Z")).toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(startOfUtcWeek(new Date("2026-12-06T23:59:59Z")).toISOString()).toBe("2026-11-30T00:00:00.000Z");
  });

  it("fills empty weeks, orders newest first and computes step-to-step conversion", () => {
    const rows = [
      { week: "2026-11-30", type: "SIGNUP", users: 4 },
      { week: "2026-11-30", type: "EMAIL_VERIFIED", users: 3 },
      { week: "2026-11-30", type: "PROFILE_COMPLETED", users: 3 },
      { week: "2026-11-30", type: "APPLICATION_SENT", users: 1 },
      { week: "2026-11-16", type: "SIGNUP", users: BigInt(2) },
      { week: "2026-11-16", type: "EMAIL_VERIFIED", users: BigInt(2) },
    ];
    const { cohorts, total } = buildFunnelCohorts(rows, new Date("2026-11-16T00:00:00Z"), 3);
    expect(cohorts.map((c) => c.week)).toEqual(["2026-11-30", "2026-11-23", "2026-11-16"]);
    const [latest, empty, oldest] = cohorts;
    expect(latest?.steps.map((s) => s.users)).toEqual([4, 3, 3, 0, 0, 1, 0]);
    expect(latest?.steps.map((s) => s.conversion)).toEqual([null, 0.75, 1, 0, null, null, 0]);
    expect(empty?.steps.every((s) => s.users === 0 && s.conversion === null)).toBe(true);
    expect(oldest?.steps.slice(0, 3).map((s) => s.conversion)).toEqual([null, 1, 0]);
    expect(total.map((s) => s.users)).toEqual([6, 5, 3, 0, 0, 1, 0]);
    expect(total[1]?.conversion).toBeCloseTo(5 / 6);
  });

  it("queries the last 12 weeks with bound parameters", async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([]);
    const report = await funnelReport(actor("ADMIN"), { now: new Date("2026-12-02T12:00:00Z") });
    expect(report.since.toISOString()).toBe("2026-09-14T00:00:00.000Z");
    expect(report.until.toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(report.cohorts).toHaveLength(12);
    const sql = vi.mocked(db.$queryRaw).mock.calls[0]?.[0] as unknown as { values: unknown[] };
    expect(sql.values).toEqual(["2026-09-14T00:00:00.000", "2026-12-07T00:00:00.000"]);
  });
});

describe("funnel report access", () => {
  it("is staff-only", async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([]);
    await expect(funnelReport(actor("USER"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(db.$queryRaw).not.toHaveBeenCalled();
    await expect(funnelReport(actor("MODERATOR"))).resolves.toBeDefined();
    await expect(funnelReport(actor("ADMIN"))).resolves.toBeDefined();
  });

  it("needs a recent second factor, like the other staff tools", async () => {
    vi.mocked(db.$queryRaw).mockResolvedValue([]);
    await expect(funnelReport(actor("ADMIN", null))).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(funnelReport(actor("MODERATOR", new Date(Date.now() - 60 * 60 * 1000)))).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
