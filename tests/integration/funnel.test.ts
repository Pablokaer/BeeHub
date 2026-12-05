import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { signup, verifyEmail } from "@/server/auth/service";
import { createProject } from "@/server/projects";
import { createOpportunity, setOpportunityStatus } from "@/server/opportunities";
import { applyToOpportunity, updateApplicationStatus } from "@/server/applications";
import { funnelReport, recordFunnelEvent } from "@/server/funnel";
import { AVATAR_ART } from "@/lib/art-catalog";
import type { FunnelEventType } from "@/generated/prisma/enums";
import { createUser, deleteAccountNow, drainJobs, resetDb, setSkills, withRecentTwoFactor } from "../helpers";

const projectInput = (slug: string) => ({
  name: `Project ${slug}`,
  slug,
  summary: "An AI assistant that helps students study better.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: ["Python"],
  topics: ["Education"],
});

const oppInput = (owner: string, publish: boolean) => ({
  owner,
  position: "frontend-developer",
  title: "Frontend developer for our study assistant",
  description: "Help us build the web interface in React and TypeScript. Beginners welcome.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: ["React"],
  topics: ["Education"],
  publish,
});

const eventsOf = async (userId: string) =>
  (await db.funnelEvent.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { type: true } })).map((e) => e.type);

function tokenFrom(text: string) {
  const m = text.match(/token=([A-Za-z0-9_-]+)/);
  if (!m?.[1]) throw new Error("no token in email");
  return decodeURIComponent(m[1]);
}

describe("activation funnel events", () => {
  beforeEach(resetDb);
  afterEach(() => vi.restoreAllMocks());

  it("records one event per step, the first time each step is reached", async () => {
    const u = (await signup({ displayName: "Ana Silva", username: "ana", email: "ana@example.test", password: "correct horse battery", ageConfirmed: true }))!;
    expect(await eventsOf(u.id)).toEqual(["SIGNUP"]);
    // The verification email is sent by the `send-email` job.
    await drainJobs();
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { to: "ana@example.test", kind: "verify-email" } });
    await verifyEmail(tokenFrom(mail.text));
    expect(await eventsOf(u.id)).toContain("EMAIL_VERIFIED");

    const owner = await createUser({ username: "owner" });
    const applicant = await createUser({ username: "applicant" });

    // Profile: only once every checklist item is filled in.
    await setSkills(applicant, ["React"], { headline: "Frontend dev", availability: ["OPEN_TO_VOLUNTEER"] });
    expect(await eventsOf(applicant.id)).not.toContain("PROFILE_COMPLETED");
    await setSkills(applicant, ["React"], { headline: "Frontend dev", availability: ["OPEN_TO_VOLUNTEER"], avatarArt: AVATAR_ART[0]?.id });
    expect(await eventsOf(applicant.id)).toContain("PROFILE_COMPLETED");

    const project = await createProject(owner, projectInput("study-ai"));
    // A draft is not a publication; publishing it later is.
    const draft = await createOpportunity(owner, oppInput(`project:${project.id}`, false));
    expect(await eventsOf(owner.id)).not.toContain("OPPORTUNITY_PUBLISHED");
    await setOpportunityStatus(owner, draft.id, "OPEN");
    expect(await eventsOf(owner.id)).toContain("OPPORTUNITY_PUBLISHED");

    const app = await applyToOpportunity(applicant, { opportunityId: draft.id, message: "I'd love to help build the React interface!" });
    await updateApplicationStatus(owner, app.id, "IN_REVIEW");
    expect(await eventsOf(applicant.id)).not.toContain("APPLICATION_ACCEPTED");
    await updateApplicationStatus(owner, app.id, "ACCEPTED");

    // Repeating steps adds nothing.
    await createProject(owner, projectInput("study-ai-2"));
    await createOpportunity(owner, oppInput(`project:${project.id}`, true));

    expect(await eventsOf(owner.id)).toEqual(["SIGNUP", "PROJECT_CREATED", "OPPORTUNITY_PUBLISHED"]);
    expect(await eventsOf(applicant.id)).toEqual(["SIGNUP", "PROFILE_COMPLETED", "APPLICATION_SENT", "APPLICATION_ACCEPTED"]);
    // The acceptance belongs to the applicant, not to the manager who accepted.
    expect(await db.funnelEvent.count({ where: { userId: owner.id, type: "APPLICATION_ACCEPTED" } })).toBe(0);
  });

  it("is idempotent under repeats and concurrency", async () => {
    const u = await createUser();
    await Promise.all(Array.from({ length: 5 }, () => recordFunnelEvent(u.id, "PROJECT_CREATED")));
    const first = await db.funnelEvent.findUniqueOrThrow({ where: { userId_type: { userId: u.id, type: "PROJECT_CREATED" } } });
    await recordFunnelEvent(u.id, "PROJECT_CREATED");
    expect(await db.funnelEvent.count({ where: { userId: u.id, type: "PROJECT_CREATED" } })).toBe(1);
    // The first occurrence is kept.
    expect((await db.funnelEvent.findUniqueOrThrow({ where: { id: first.id } })).createdAt).toEqual(first.createdAt);
  });

  it("never fails the user's action when recording fails", async () => {
    const owner = await createUser();
    // Spy on the logger, not console: the test env sets LOG_LEVEL=error, which drops warn lines.
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    vi.spyOn(db.funnelEvent, "createMany").mockRejectedValue(new Error("boom"));
    const project = await createProject(owner, projectInput("still-works"));
    expect(project.slug).toBe("still-works");
    expect(warn).toHaveBeenCalledWith("funnel.record_failed", expect.objectContaining({ type: "PROJECT_CREATED" }));
    expect(await db.project.count({ where: { slug: "still-works" } })).toBe(1);
  });

  it("deletes a member's events with the account", async () => {
    const u = await createUser({ username: "dora" });
    await recordFunnelEvent(u.id, "PROJECT_CREATED");
    await deleteAccountNow(u, "correct horse battery");
    expect(await db.funnelEvent.count({ where: { userId: u.id } })).toBe(0);
  });
});

describe("activation funnel report", () => {
  beforeEach(resetDb);

  const now = new Date("2026-12-02T12:00:00Z"); // Wednesday; the week starts Monday 2026-11-30

  async function member(signedUpAt: string, steps: FunnelEventType[]) {
    const u = await createUser();
    await db.funnelEvent.update({ where: { userId_type: { userId: u.id, type: "SIGNUP" } }, data: { createdAt: new Date(signedUpAt) } });
    for (const type of steps) await recordFunnelEvent(u.id, type);
    return u;
  }

  it("groups signups into weekly cohorts and counts each step", async () => {
    await member("2026-11-30T00:00:00Z", ["EMAIL_VERIFIED", "PROFILE_COMPLETED", "APPLICATION_SENT"]);
    await member("2026-12-02T09:00:00Z", ["EMAIL_VERIFIED"]);
    await member("2026-12-01T09:00:00Z", []);
    await member("2026-11-29T23:59:59Z", ["EMAIL_VERIFIED", "PROJECT_CREATED"]); // previous week
    await member("2026-09-13T23:59:59Z", ["EMAIL_VERIFIED"]); // before the 12-week window
    const admin = withRecentTwoFactor({ ...(await member("2025-01-01T00:00:00Z", [])), role: "ADMIN" as const }); // signed up long before the window

    const report = await funnelReport(admin, { now });
    expect(report.cohorts).toHaveLength(12);
    expect(report.cohorts[0]?.week).toBe("2026-11-30");
    expect(report.cohorts[11]?.week).toBe("2026-09-14");

    const [thisWeek, lastWeek] = report.cohorts;
    expect(thisWeek?.steps.map((s) => s.users)).toEqual([3, 2, 1, 0, 0, 1, 0]);
    expect(thisWeek?.steps[1]?.conversion).toBeCloseTo(2 / 3);
    expect(thisWeek?.steps[2]?.conversion).toBeCloseTo(1 / 2);
    expect(lastWeek?.steps.map((s) => s.users)).toEqual([1, 1, 0, 1, 0, 0, 0]);
    expect(report.cohorts.slice(2).every((c) => c.steps[0]?.users === 0)).toBe(true);
    expect(report.total.map((s) => s.users)).toEqual([4, 3, 1, 1, 0, 1, 0]);
  });

  it("is only available to staff", async () => {
    const regular = await createUser();
    const moderator = await createUser({ role: "MODERATOR" });
    await expect(funnelReport(regular, { now })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(funnelReport(moderator, { now })).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(funnelReport(withRecentTwoFactor(moderator), { now })).resolves.toMatchObject({ cohorts: expect.any(Array) });
  });
});
