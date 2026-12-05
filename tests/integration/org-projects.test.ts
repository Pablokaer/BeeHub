import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { getProjectRole } from "@/server/authz";
import { createOrganization, removeOrgMember } from "@/server/organizations";
import { inviteToOrganization, respondToInvitation } from "@/server/invitations";
import { createProject, setProjectArchived, transferProjectOwnership, updateProject } from "@/server/projects";
import { requestPartnership } from "@/server/partnerships";
import type { MemberRole } from "@/generated/prisma/enums";
import { createUser, resetDb, type TestUser } from "../helpers";

// SEC-06: an organization, not the member who created it, owns an org project.

const projectInput = (slug: string, organizationId?: string) => ({
  name: `Project ${slug}`,
  slug,
  summary: "A project used to test organization ownership.",
  category: "WEB" as const,
  stage: "IDEA" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: false,
  acceptsBeginners: false,
  organizationId,
  tech: [],
  topics: [],
});

async function joinOrg(owner: TestUser, organizationId: string, user: TestUser, role: Exclude<MemberRole, "OWNER">) {
  const inv = await inviteToOrganization(owner, organizationId, { username: user.username, role });
  await respondToInvitation(user, inv.id, true);
}

const directRole = async (projectId: string, userId: string) =>
  (await db.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } }))?.role ?? null;

describe("organization-owned projects", () => {
  beforeEach(resetDb);

  it("gives the creator no direct ownership and org owners/admins owner-level control", async () => {
    const owner = await createUser();
    const admin = await createUser();
    const editor = await createUser();
    const org = await createOrganization(owner, { name: "Acme", slug: "acme-own", type: "COMPANY", tags: [] });
    await joinOrg(owner, org.id, admin, "ADMIN");
    await joinOrg(owner, org.id, editor, "EDITOR");

    const p = await createProject(editor, projectInput("org-made", org.id));
    expect(await directRole(p.id, editor.id)).toBe("ADMIN");
    expect(await db.projectMember.count({ where: { projectId: p.id, role: "OWNER" } })).toBe(0);
    expect(await getProjectRole(editor.id, p.id)).toBe("ADMIN");
    expect(await getProjectRole(admin.id, p.id)).toBe("OWNER");
    expect(await getProjectRole(owner.id, p.id)).toBe("OWNER");

    // Owner-only actions follow org roles.
    await expect(setProjectArchived(editor, p.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setProjectArchived(admin, p.id, true);
    await setProjectArchived(owner, p.id, false);
    await expect(transferProjectOwnership(admin, p.id, editor.id)).rejects.toMatchObject({ code: "VALIDATION" });

    // Personal projects still have a direct owner.
    const personal = await createProject(editor, projectInput("solo-made"));
    expect(await directRole(personal.id, editor.id)).toBe("OWNER");
  });

  it("strips control of org projects from a member who leaves or is removed", async () => {
    const owner = await createUser();
    const leaver = await createUser();
    const removed = await createUser();
    const org = await createOrganization(owner, { name: "Beta", slug: "beta-own", type: "STARTUP", tags: [] });
    await joinOrg(owner, org.id, leaver, "ADMIN");
    await joinOrg(owner, org.id, removed, "EDITOR");
    const a = await createProject(leaver, projectInput("made-by-leaver", org.id));
    const b = await createProject(removed, projectInput("made-by-removed", org.id));
    const mine = await createProject(leaver, projectInput("leaver-personal"));

    await removeOrgMember(leaver, org.id, leaver.id);
    expect(await directRole(a.id, leaver.id)).toBe("EDITOR");
    expect(await getProjectRole(leaver.id, a.id)).toBe("EDITOR");
    await expect(setProjectArchived(leaver, a.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateProject(leaver, a.id, projectInput("made-by-leaver"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Projects outside the organization are untouched.
    expect(await directRole(mine.id, leaver.id)).toBe("OWNER");

    await removeOrgMember(owner, org.id, removed.id);
    expect(await getProjectRole(removed.id, b.id)).toBe("EDITOR");
  });

  it("hands ownership to the org on move and back to the actor on detach", async () => {
    const owner = await createUser();
    const founder = await createUser();
    const org = await createOrganization(owner, { name: "Gamma", slug: "gamma-own", type: "COMPANY", tags: [] });
    await joinOrg(owner, org.id, founder, "EDITOR");
    const p = await createProject(founder, projectInput("moving-proj"));

    // Moving in requires direct project ownership and publish rights in the org.
    await expect(updateProject(owner, p.id, projectInput("moving-proj", org.id))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await updateProject(founder, p.id, projectInput("moving-proj", org.id));
    expect(await directRole(p.id, founder.id)).toBe("ADMIN");
    expect(await getProjectRole(owner.id, p.id)).toBe("OWNER");

    // The former owner can no longer take it back out, nor can an org admin; the org owner can.
    await expect(updateProject(founder, p.id, projectInput("moving-proj"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const admin = await createUser();
    await joinOrg(owner, org.id, admin, "ADMIN");
    await expect(updateProject(admin, p.id, projectInput("moving-proj"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await directRole(p.id, admin.id)).toBeNull();
    await updateProject(owner, p.id, projectInput("moving-proj"));
    expect(await directRole(p.id, owner.id)).toBe("OWNER");
    expect(await directRole(p.id, founder.id)).toBe("ADMIN");
    expect(await getProjectRole(owner.id, p.id)).toBe("OWNER");
    const moves = await db.auditLog.findMany({ where: { action: "project.moved", entityId: p.id }, orderBy: { createdAt: "asc" } });
    expect(moves.map((m) => m.metadata)).toEqual([{ from: null, to: org.id }, { from: org.id, to: null }]);
  });

  it("notifies the org's owners and admins about partnership requests to an org project", async () => {
    const owner = await createUser();
    const creator = await createUser();
    const requester = await createUser();
    const org = await createOrganization(owner, { name: "Delta", slug: "delta-own", type: "COMPANY", tags: [] });
    await joinOrg(owner, org.id, creator, "EDITOR");
    const target = await createProject(creator, projectInput("org-target", org.id));
    const from = await createProject(requester, projectInput("requester-proj"));
    await requestPartnership(requester, { projectId: from.id }, { projectId: target.id }, "Let's team up.");
    const notified = await db.notification.findMany({ where: { type: "PARTNERSHIP_REQUEST" }, select: { userId: true } });
    expect(notified.map((n) => n.userId).sort()).toEqual([owner.id, creator.id].sort());
  });
});
