import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  createOrganization,
  getOrganizationForManage,
  getOrganizationPage,
  listMyOrganizations,
  removeOrgMember,
  setOrganizationArchived,
  transferOrgOwnership,
  updateOrganization,
  updateOrgMemberRole,
} from "@/server/organizations";
import { inviteToOrganization, respondToInvitation } from "@/server/invitations";
import { createProject } from "@/server/projects";
import { createOpportunity } from "@/server/opportunities";
import { follow } from "@/server/social/graph";
import { createUser, resetDb, viewerOf, withRecentTwoFactor, type TestUser } from "../helpers";

const orgInput = (slug: string, extra: Record<string, unknown> = {}) => ({ name: "Acme Labs", slug, type: "STARTUP" as const, tags: ["Fintech"], ...extra });

async function addMember(owner: TestUser, organizationId: string, user: TestUser, role: "ADMIN" | "EDITOR" | "MEMBER") {
  const inv = await inviteToOrganization(owner, organizationId, { username: user.username, role });
  await respondToInvitation(user, inv.id, true);
}

describe("organizations", () => {
  beforeEach(resetDb);

  it("updates details, renames the handle and rejects taken handles", async () => {
    const owner = await createUser({ username: "owner" });
    const editor = await createUser({ username: "editor" });
    const org = await createOrganization(owner, orgInput("acme-labs"));
    await createOrganization(owner, orgInput("taken-org", { name: "Other" }));
    await addMember(owner, org.id, editor, "EDITOR");
    await expect(createOrganization(owner, orgInput("acme-labs"))).rejects.toMatchObject({ code: "VALIDATION" });

    // Editors edit details but can't rename the handle.
    await updateOrganization(editor, org.id, orgInput("acme-labs", { tagline: "Payments for everyone", website: "https://acme.test", size: "S2_10", tags: ["Payments"] }));
    await expect(updateOrganization(editor, org.id, orgInput("acme-new"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateOrganization(owner, org.id, orgInput("taken-org"))).rejects.toMatchObject({ code: "VALIDATION" });
    await updateOrganization(owner, org.id, orgInput("acme-new"));
    const row = await db.organization.findUniqueOrThrow({ where: { id: org.id }, include: { tags: { include: { tag: true } } } });
    expect(row.slug).toBe("acme-new");
    expect(row.tagline).toBeNull();
    expect(row.tags.map((t) => t.tag.name)).toEqual(["Fintech"]);
    expect(await db.handle.findUnique({ where: { handle: "acme-new" } })).toMatchObject({ organizationId: org.id });
    expect(await db.handle.findUnique({ where: { handle: "acme-labs" } })).toBeNull();
  });

  it("shows the public page, hiding private projects and archived orgs from outsiders", async () => {
    const owner = await createUser({ username: "owner" });
    const fan = await createUser({ username: "fan" });
    const gone = await createUser({ username: "gone" });
    const org = await createOrganization(owner, orgInput("acme-labs"));
    await addMember(owner, org.id, gone, "MEMBER");
    await db.user.update({ where: { id: gone.id }, data: { status: "SUSPENDED" } });
    const base = { summary: "An org-owned project summary.", category: "WEB" as const, stage: "IDEA" as const, isOpenSource: false, acceptsBeginners: false, organizationId: org.id, tech: [], topics: [] };
    await createProject(owner, { ...base, name: "Public One", slug: "public-one", visibility: "PUBLIC" });
    await createProject(owner, { ...base, name: "Secret One", slug: "secret-one", visibility: "PRIVATE" });
    await createOpportunity(owner, {
      owner: `org:${org.id}`, position: "frontend-developer", title: "Frontend developer wanted",
      description: "Help us build the web interface in React and TypeScript.", category: "ENGINEERING",
      collaborationType: "VOLUNTEER", workMode: "REMOTE", compensationType: "NONE", skills: [], topics: [], publish: true,
    });
    await follow(fan, { organizationId: org.id });

    const outside = (await getOrganizationPage(viewerOf(fan), "acme-labs"))!;
    expect(outside.viewerRole).toBeNull();
    expect(outside.projects.map((p) => p.slug)).toEqual(["public-one"]);
    expect(outside.opportunities).toHaveLength(1);
    expect(outside.followers).toBe(1);
    expect(outside.followStatus).toBeTruthy();
    expect(outside.org.members.map((m) => m.user.username)).toEqual(["owner"]);
    const inside = (await getOrganizationPage(viewerOf(owner), "acme-labs"))!;
    expect(inside.viewerRole).toBe("OWNER");
    expect(inside.projects).toHaveLength(2);
    expect(await getOrganizationPage(null, "nope")).toBeNull();

    // Archiving closes open opportunities and hides the page from outsiders.
    await expect(setOrganizationArchived(fan, org.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await setOrganizationArchived(owner, org.id, true);
    expect(await db.opportunity.count({ where: { status: "OPEN" } })).toBe(0);
    expect(await getOrganizationPage(null, "acme-labs")).toBeNull();
    expect(await getOrganizationPage(viewerOf(owner), "acme-labs")).not.toBeNull();
    expect(await getOrganizationPage(withRecentTwoFactor(viewerOf(await createUser({ role: "MODERATOR" }))), "acme-labs")).not.toBeNull();
    await setOrganizationArchived(owner, org.id, false);
    expect(await getOrganizationPage(null, "acme-labs")).not.toBeNull();

    await db.organization.update({ where: { id: org.id }, data: { status: "REMOVED" } });
    expect(await getOrganizationPage(viewerOf(owner), "acme-labs")).toBeNull();
    expect(await listMyOrganizations(owner)).toHaveLength(0);
  });

  it("manages members, roles and ownership", async () => {
    const owner = await createUser({ username: "owner" });
    const admin = await createUser({ username: "org-admin" });
    const editor = await createUser({ username: "editor" });
    const member = await createUser({ username: "member" });
    const outsider = await createUser({ username: "outsider" });
    const org = await createOrganization(owner, orgInput("acme-labs"));
    await addMember(owner, org.id, admin, "ADMIN");
    await addMember(owner, org.id, editor, "EDITOR");
    await addMember(owner, org.id, member, "MEMBER");

    expect((await listMyOrganizations(admin)).map((m) => [m.role, m.organization.slug])).toEqual([["ADMIN", "acme-labs"]]);
    const manage = await getOrganizationForManage(editor, "acme-labs");
    expect(manage.role).toBe("EDITOR");
    expect(manage.org.members).toHaveLength(4);
    await expect(getOrganizationForManage(member, "acme-labs")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getOrganizationForManage(owner, "nope")).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(updateOrgMemberRole(owner, org.id, outsider.id, "MEMBER")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(updateOrgMemberRole(owner, org.id, owner.id, "MEMBER")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(updateOrgMemberRole(owner, org.id, admin.id, "OWNER")).rejects.toMatchObject({ code: "VALIDATION" });
    // Admins can't grant admin.
    await expect(updateOrgMemberRole(admin, org.id, member.id, "ADMIN")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await updateOrgMemberRole(admin, org.id, member.id, "EDITOR");

    await expect(removeOrgMember(owner, org.id, outsider.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(removeOrgMember(admin, org.id, owner.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await removeOrgMember(admin, org.id, member.id);
    await removeOrgMember(editor, org.id, editor.id);
    expect(await db.organizationMember.count({ where: { organizationId: org.id } })).toBe(2);
    expect(await db.auditLog.count({ where: { action: "org.member.left" } })).toBe(1);

    await expect(transferOrgOwnership(admin, org.id, admin.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(transferOrgOwnership(owner, org.id, outsider.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(transferOrgOwnership(owner, org.id, owner.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await transferOrgOwnership(owner, org.id, admin.id);
    const roles = await db.organizationMember.findMany({ where: { organizationId: org.id }, select: { userId: true, role: true } });
    expect(Object.fromEntries(roles.map((r) => [r.userId, r.role]))).toEqual({ [admin.id]: "OWNER", [owner.id]: "ADMIN" });
  });
});
