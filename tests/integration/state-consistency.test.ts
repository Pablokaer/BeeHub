import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createProject, setProjectArchived, updateProject } from "@/server/projects";
import { createOrganization, setOrganizationArchived } from "@/server/organizations";
import { createOpportunity, setOpportunityStatus, updateOpportunity } from "@/server/opportunities";
import { applyToOpportunity, updateApplicationStatus } from "@/server/applications";
import { createUser, resetDb } from "../helpers";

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
