import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createProject, setProjectArchived, updateProject } from "@/server/projects";
import { createOrganization, setOrganizationArchived } from "@/server/organizations";
import { createOpportunity, setOpportunityStatus, updateOpportunity } from "@/server/opportunities";
import { applyToOpportunity, updateApplicationStatus, withdrawApplication } from "@/server/applications";
import { applyAction } from "@/server/moderation";
import { blockUser } from "@/server/social/graph";
import { createUser, resetDb, withRecentTwoFactor } from "../helpers";

/** SEC-18: opportunity, project and organization states stay consistent. */

const projectInput = (slug: string, extra: Record<string, unknown> = {}) => ({
  name: `Project ${slug}`,
  slug,
  summary: "A project that keeps its states consistent.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: ["Python"],
  topics: ["Education"],
  ...extra,
});

const oppInput = (owner: string, extra: Record<string, unknown> = {}) => ({
  owner,
  position: "frontend-developer",
  title: "Frontend developer",
  description: "Help us build the web interface in React and TypeScript. Beginners welcome.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: ["React"],
  topics: ["Education"],
  publish: true,
  ...extra,
});

const orgInput = (slug: string) => ({ name: `Org ${slug}`, slug, type: "STARTUP" as const, tags: ["Fintech"] });

const closedNotices = (userId: string) =>
  db.notification.count({ where: { userId, type: "APPLICATION_STATUS", text: { contains: "has closed" } } });

describe("project transitions close their opportunities", () => {
  beforeEach(resetDb);

  it("closes open opportunities and tells pending applicants when a project goes private", async () => {
    const owner = await createUser();
    const pending = await createUser();
    const decided = await createUser();
    const p = await createProject(owner, projectInput("going-private"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    const draft = await createOpportunity(owner, oppInput(`project:${p.id}`, { publish: false }));
    await applyToOpportunity(pending, { opportunityId: opp.id, message: "I would love to help with this." });
    const rejected = await applyToOpportunity(decided, { opportunityId: opp.id, message: "Count me in for this one." });
    await updateApplicationStatus(owner, rejected.id, "REJECTED");

    await updateProject(owner, p.id, projectInput("going-private", { visibility: "PRIVATE" }));

    expect(await db.opportunity.findUniqueOrThrow({ where: { id: opp.id } })).toMatchObject({ status: "CLOSED", closedAt: expect.any(Date) });
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
    expect(await closedNotices(pending.id)).toBe(1);
    expect(await closedNotices(decided.id)).toBe(0);

    // A private project can't reopen or publish them again.
    await expect(setOpportunityStatus(owner, opp.id, "OPEN")).rejects.toThrow(/public/);
    await expect(updateOpportunity(owner, draft.id, oppInput(`project:${p.id}`))).rejects.toThrow(/public/);
  });

  it("does not touch opportunities when a private project stays private", async () => {
    const owner = await createUser();
    const p = await createProject(owner, projectInput("still-private", { visibility: "PRIVATE" }));
    const draft = await createOpportunity(owner, oppInput(`project:${p.id}`, { publish: false }));
    await updateProject(owner, p.id, projectInput("still-private", { visibility: "PRIVATE", name: "Renamed" }));
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
  });

  it("closes open opportunities on archive, blocks decisions and reopening until restored", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const p = await createProject(owner, projectInput("to-archive"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    const app = await applyToOpportunity(applicant, { opportunityId: opp.id, message: "I would love to help with this." });

    await setProjectArchived(owner, p.id, true);
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: opp.id } })).status).toBe("CLOSED");
    expect(await closedNotices(applicant.id)).toBe(1);

    await expect(updateApplicationStatus(owner, app.id, "ACCEPTED")).rejects.toThrow(/no longer active/);
    await expect(setOpportunityStatus(owner, opp.id, "OPEN")).rejects.toThrow(/must be active/);

    await setProjectArchived(owner, p.id, false);
    await setOpportunityStatus(owner, opp.id, "OPEN");
    await updateApplicationStatus(owner, app.id, "ACCEPTED");
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).status).toBe("ACCEPTED");
  });

  it("rejects new applications and decisions once the project is removed", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const late = await createUser();
    const p = await createProject(owner, projectInput("removed-proj"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    const app = await applyToOpportunity(applicant, { opportunityId: opp.id, message: "I would love to help with this." });
    // Simulate a moderation removal that left the opportunity open.
    await db.project.update({ where: { id: p.id }, data: { status: "REMOVED" } });

    await expect(applyToOpportunity(late, { opportunityId: opp.id, message: "Is this still open for me?" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(updateApplicationStatus(owner, app.id, "REJECTED")).rejects.toThrow();
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).status).toBe("RECEIVED");
  });
});

describe("organization transitions", () => {
  beforeEach(resetDb);

  it("closes org opportunities on archive and blocks reopening, decisions and new applications", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const late = await createUser();
    const org = await createOrganization(owner, orgInput("archived-org"));
    const opp = await createOpportunity(owner, oppInput(`org:${org.id}`), { announce: false });
    const app = await applyToOpportunity(applicant, { opportunityId: opp.id, message: "I would love to help with this." });
    // Opportunities of the organization's projects follow it too; other projects are untouched.
    const orgProject = await createProject(owner, projectInput("org-project", { organizationId: org.id }));
    const projectOpp = await createOpportunity(owner, oppInput(`project:${orgProject.id}`), { announce: false });
    await applyToOpportunity(applicant, { opportunityId: projectOpp.id, message: "Happy to help the project too." });
    const otherProject = await createProject(owner, projectInput("unrelated-project"));
    const otherOpp = await createOpportunity(owner, oppInput(`project:${otherProject.id}`), { announce: false });

    await setOrganizationArchived(owner, org.id, true);
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: opp.id } })).status).toBe("CLOSED");
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: projectOpp.id } })).status).toBe("CLOSED");
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: otherOpp.id } })).status).toBe("OPEN");
    expect(await closedNotices(applicant.id)).toBe(2);

    await expect(setOpportunityStatus(owner, opp.id, "OPEN")).rejects.toThrow(/organization must be active/);
    await expect(updateApplicationStatus(owner, app.id, "ACCEPTED")).rejects.toThrow(/no longer active/);
    await expect(applyToOpportunity(late, { opportunityId: opp.id, message: "Is this still open for me?" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("keeps archived organizations from gaining projects or sending applications", async () => {
    const owner = await createUser();
    const other = await createUser();
    const org = await createOrganization(owner, orgInput("dormant-org"));
    const p = await createProject(owner, projectInput("independent"));
    const opp = await createOpportunity(other, oppInput("user"), { announce: false });
    await setOrganizationArchived(owner, org.id, true);

    await expect(createProject(owner, projectInput("new-under-org", { organizationId: org.id }))).rejects.toThrow(/archived/);
    await expect(updateProject(owner, p.id, projectInput("independent", { organizationId: org.id }))).rejects.toThrow(/archived/);
    await expect(applyToOpportunity(owner, { opportunityId: opp.id, message: "Applying on behalf of the org.", organizationId: org.id })).rejects.toThrow(/archived/);
    expect(await db.project.count({ where: { organizationId: org.id } })).toBe(0);

    // Restoring the organization lifts the block.
    await setOrganizationArchived(owner, org.id, false);
    await updateProject(owner, p.id, projectInput("independent", { organizationId: org.id }));
    expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).organizationId).toBe(org.id);
  });
});

describe("publishing requires a verified email", () => {
  beforeEach(resetDb);

  it("blocks publishing through edit and reopening for unverified users", async () => {
    const owner = await createUser();
    const p = await createProject(owner, projectInput("verify-me"));
    const draft = await createOpportunity(owner, oppInput(`project:${p.id}`, { publish: false }));
    const open = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    await setOpportunityStatus(owner, open.id, "CLOSED");

    const unverified = { ...owner, emailVerified: false };
    await expect(updateOpportunity(unverified, draft.id, oppInput(`project:${p.id}`))).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    await expect(setOpportunityStatus(unverified, open.id, "OPEN")).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    await expect(setOpportunityStatus(unverified, draft.id, "OPEN")).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    await expect(createOpportunity(unverified, oppInput(`project:${p.id}`))).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });

    // Saving a draft and closing still work without verification.
    await updateOpportunity(unverified, draft.id, oppInput(`project:${p.id}`, { publish: false, title: "Still a draft" }));
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
  });
});

describe("moderation removals close opportunities like an owner's close (#218)", () => {
  beforeEach(resetDb);

  const reason = "Coordinated spam campaign";
  const moderator = async () => withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
  const notices = (userId: string) => db.notification.findMany({ where: { userId, type: "APPLICATION_STATUS" } });

  it("removing a project closes its open opportunities and tells pending applicants, anonymously and without the reason", async () => {
    const owner = await createUser();
    const pending = await createUser();
    const decided = await createUser();
    const mod = await moderator();
    // The pending applicant wants these by email too, so the digest (with its unsubscribe link) picks the notice up.
    await db.notificationPreference.create({ data: { userId: pending.id, type: "APPLICATION_STATUS", inApp: true, email: true } });
    const p = await createProject(owner, projectInput("mod-removed"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    await applyToOpportunity(pending, { opportunityId: opp.id, message: "I would love to help with this." });
    const rejected = await applyToOpportunity(decided, { opportunityId: opp.id, message: "Count me in for this one." });
    await updateApplicationStatus(owner, rejected.id, "REJECTED");
    const before = (await notices(decided.id)).length;

    await applyAction(mod, "PROJECT", p.id, "remove_content", reason);

    expect(await db.opportunity.findUniqueOrThrow({ where: { id: opp.id } })).toMatchObject({ status: "CLOSED", closedAt: expect.any(Date) });
    const [notice, ...rest] = await notices(pending.id);
    expect(rest).toHaveLength(0);
    expect(notice).toMatchObject({ actorId: null, emailStatus: "QUEUED", href: "/applications" });
    expect(notice?.text).toContain("has closed");
    expect(notice?.text).not.toContain(reason);
    expect(notice?.text).not.toMatch(/moderat|removed/i);
    expect((await notices(decided.id)).length).toBe(before);
  });

  it("respects an applicant who turned these notifications off", async () => {
    const owner = await createUser();
    const quiet = await createUser();
    const mod = await moderator();
    await db.notificationPreference.create({ data: { userId: quiet.id, type: "APPLICATION_STATUS", inApp: false, email: false } });
    const p = await createProject(owner, projectInput("mod-quiet"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    await applyToOpportunity(quiet, { opportunityId: opp.id, message: "I would love to help with this." });

    await applyAction(mod, "PROJECT", p.id, "remove_content", reason);
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: opp.id } })).status).toBe("CLOSED");
    expect(await closedNotices(quiet.id)).toBe(0);
  });

  it("removing an organization closes its own and its projects' open opportunities", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const mod = await moderator();
    const org = await createOrganization(owner, orgInput("mod-org"));
    const orgOpp = await createOpportunity(owner, oppInput(`org:${org.id}`), { announce: false });
    const orgProject = await createProject(owner, projectInput("mod-org-project", { organizationId: org.id }));
    const projectOpp = await createOpportunity(owner, oppInput(`project:${orgProject.id}`), { announce: false });
    const other = await createProject(owner, projectInput("mod-unrelated"));
    const otherOpp = await createOpportunity(owner, oppInput(`project:${other.id}`), { announce: false });
    await applyToOpportunity(applicant, { opportunityId: orgOpp.id, message: "I would love to help with this." });
    await applyToOpportunity(applicant, { opportunityId: projectOpp.id, message: "Happy to help the project too." });

    await applyAction(mod, "ORGANIZATION", org.id, "remove_content", reason);

    expect((await db.opportunity.findUniqueOrThrow({ where: { id: orgOpp.id } })).status).toBe("CLOSED");
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: projectOpp.id } })).status).toBe("CLOSED");
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: otherOpp.id } })).status).toBe("OPEN");
    expect(await closedNotices(applicant.id)).toBe(2);
    expect((await notices(applicant.id)).every((n) => n.actorId === null && !n.text.includes(reason))).toBe(true);
  });

  it("removing an open opportunity tells its pending applicants; removing a closed one does not", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const mod = await moderator();
    const p = await createProject(owner, projectInput("mod-opp"));
    const open = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    const closed = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    await applyToOpportunity(applicant, { opportunityId: open.id, message: "I would love to help with this." });
    await applyToOpportunity(applicant, { opportunityId: closed.id, message: "Happy to help with this one too." });
    await setOpportunityStatus(owner, closed.id, "CLOSED");

    await applyAction(mod, "OPPORTUNITY", open.id, "remove_content", reason);
    await applyAction(mod, "OPPORTUNITY", closed.id, "remove_content", reason);

    expect((await db.opportunity.findUniqueOrThrow({ where: { id: open.id } })).status).toBe("REMOVED");
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: closed.id } })).status).toBe("REMOVED");
    const [notice, ...rest] = await notices(applicant.id);
    expect(rest).toHaveLength(0);
    expect(notice).toMatchObject({ actorId: null });
    expect(notice?.text).not.toContain(reason);

    // Restoring brings it back closed, without a second notice.
    await applyAction(mod, "OPPORTUNITY", open.id, "restore", null);
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: open.id } })).status).toBe("CLOSED");
    expect(await closedNotices(applicant.id)).toBe(1);
  });
});

describe("F-22: application transitions and blocks (#218)", () => {
  beforeEach(resetDb);

  it("refuses decisions between a manager and an applicant blocked either way, but the applicant can still withdraw", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const p = await createProject(owner, projectInput("blocked-decisions"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    const app = await applyToOpportunity(applicant, { opportunityId: opp.id, message: "I would love to help with this." });

    await blockUser(applicant, owner.id);
    await expect(updateApplicationStatus(owner, app.id, "ACCEPTED")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.projectMember.count({ where: { projectId: p.id, userId: applicant.id } })).toBe(0);

    await withdrawApplication(applicant, app.id);
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).status).toBe("WITHDRAWN");
  });

  it("does not accept an applicant whose account is no longer active", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const p = await createProject(owner, projectInput("inactive-applicant"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    const app = await applyToOpportunity(applicant, { opportunityId: opp.id, message: "I would love to help with this." });
    await db.user.update({ where: { id: applicant.id }, data: { status: "SUSPENDED" } });

    await expect(updateApplicationStatus(owner, app.id, "ACCEPTED")).rejects.toThrow(/no longer active/);
    expect(await db.projectMember.count({ where: { projectId: p.id, userId: applicant.id } })).toBe(0);
    // Other decisions still work, so the application can be closed out.
    await updateApplicationStatus(owner, app.id, "REJECTED");
    expect((await db.application.findUniqueOrThrow({ where: { id: app.id } })).status).toBe("REJECTED");
  });

  it("does not mark an archived opportunity as filled", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const p = await createProject(owner, projectInput("archived-filled"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    const app = await applyToOpportunity(applicant, { opportunityId: opp.id, message: "I would love to help with this." });
    await setOpportunityStatus(owner, opp.id, "ARCHIVED");

    await expect(updateApplicationStatus(owner, app.id, "ACCEPTED", { markFilled: true })).rejects.toThrow(/marked as filled/);
    expect((await db.opportunity.findUniqueOrThrow({ where: { id: opp.id } })).status).toBe("ARCHIVED");
  });

  it("moves an application only from the status that was checked", async () => {
    const owner = await createUser();
    const applicant = await createUser();
    const p = await createProject(owner, projectInput("racing-decisions"));
    const opp = await createOpportunity(owner, oppInput(`project:${p.id}`), { announce: false });
    const app = await applyToOpportunity(applicant, { opportunityId: opp.id, message: "I would love to help with this." });

    // A withdrawal and a decision at the same time: exactly one wins, the other gets an error.
    const results = await Promise.allSettled([withdrawApplication(applicant, app.id), updateApplicationStatus(owner, app.id, "ACCEPTED")]);
    const final = (await db.application.findUniqueOrThrow({ where: { id: app.id } })).status;
    const events = await db.applicationEvent.findMany({ where: { applicationId: app.id, fromStatus: "RECEIVED" } });
    expect(events).toHaveLength(1);
    expect(events[0]?.toStatus).toBe(final);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
});
