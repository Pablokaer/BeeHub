import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { blockConversationMember, canMessage, getConversation, listConversations, messageNotificationText, messagesSince, otherMemberName, sendMessage, startConversation, unreadConversationCount } from "@/server/messaging";
import { cancelAccountDeletion, deactivateAccount, requestAccountDeletion } from "@/server/auth/service";
import { respondToConnectionRequest, sendConnectionRequest, blockUser } from "@/server/social/graph";
import { listNotifications, markAllNotificationsRead, markNotificationRead, unreadNotificationCount, updateNotificationPreferences } from "@/server/notifications";
import { queueNotificationDigests } from "@/server/notification-email";
import { createOrganization, getOrganizationForManage, removeOrgMember, updateOrgMemberRole } from "@/server/organizations";
import { cancelInvitation, INVITATION_EXPIRY_DAYS, inviteToOrganization, inviteToProject, listMyInvitations, respondToInvitation } from "@/server/invitations";
import { createProject, removeProjectMember, transferProjectOwnership, updateProjectMember } from "@/server/projects";
import { createPost } from "@/server/posts";
import { resolveActingAs } from "@/server/authz";
import { createUser, deleteAccountNow, drainJobs, resetDb } from "../helpers";
import { at } from "@/lib/invariant";

describe("messaging", () => {
  beforeEach(resetDb);

  it("delivers messages, tracks unread state and enforces permissions", async () => {
    const a = await createUser({ username: "msg-a" });
    const b = await createUser({ username: "msg-b" });
    const c = await createUser({ username: "msg-c" });
    await db.profile.update({ where: { userId: b.id }, data: { messagePermission: "CONNECTIONS" } });
    expect(await canMessage(a.id, b.id)).toEqual({ allowed: false, reason: expect.stringContaining("connections") });
    await expect(startConversation(a, b.id)).rejects.toMatchObject({ code: "FORBIDDEN" });

    await sendConnectionRequest(a, b.id);
    await respondToConnectionRequest(b, a.id, true);
    const conv = await startConversation(a, b.id);
    const t0 = new Date(Date.now() - 1000);
    await sendMessage(a, conv, "Hello there");
    await sendMessage(a, conv, "Second message");
    expect(await unreadConversationCount(b.id)).toBe(1);
    // One notification per unread conversation, not per message.
    expect(await db.notification.count({ where: { userId: b.id, type: "NEW_MESSAGE" } })).toBe(1);
    const view = await getConversation(b, conv);
    expect(view.messages.map((m) => m.body)).toEqual(["Hello there", "Second message"]);
    expect(await unreadConversationCount(b.id)).toBe(0);
    expect((await messagesSince(b, conv, t0)).length).toBe(2);

    // Outsiders can't read it.
    await expect(getConversation(c, conv)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Blocking closes the channel in both directions.
    await blockUser(b, a.id);
    await expect(sendMessage(a, conv, "still there?")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await getConversation(a, conv)).canSend).toBe(false);
    expect((await listConversations(a))[0]?.id).toBe(conv);
  });

  it("blocks the other member from inside the thread and closes it for both sides", async () => {
    const a = await createUser({ username: "thr-a" });
    const b = await createUser({ username: "thr-b" });
    const outsider = await createUser({ username: "thr-out" });
    const mod = await createUser({ username: "thr-mod", role: "MODERATOR" });
    const conv = await startConversation(a, b.id);
    await sendMessage(a, conv, "Unwanted message");

    const before = await getConversation(b, conv);
    expect(before).toMatchObject({ canSend: true, blocked: false, blockedByViewer: false, canBlock: true });

    // Someone outside the conversation gets the same answer as a missing id, and blocks nobody.
    await expect(blockConversationMember(outsider, conv)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(blockConversationMember(outsider, "missing")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.block.count()).toBe(0);

    await blockConversationMember(b, conv);
    expect(await db.block.count({ where: { blockerId: b.id, blockedId: a.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "user.blocked", actorId: b.id, entityId: a.id } })).toBe(1);
    // The blocker sees their own block; the blocked side only sees a closed thread.
    expect(await getConversation(b, conv)).toMatchObject({ canSend: false, blocked: true, blockedByViewer: true, canBlock: false });
    expect(await getConversation(a, conv)).toMatchObject({ canSend: false, blocked: true, blockedByViewer: false });
    await expect(sendMessage(a, conv, "Hello?")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(sendMessage(b, conv, "Bye")).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Blocking again is harmless.
    await blockConversationMember(b, conv);
    expect(await db.block.count()).toBe(1);

    // Staff accounts can't be blocked, and the thread doesn't offer it.
    const staffConv = await startConversation(mod, b.id);
    expect((await getConversation(b, staffConv)).canBlock).toBe(false);
    await expect(blockConversationMember(b, staffConv)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("never copies the message into the notification or its email digest", async () => {
    const a = await createUser({ username: "priv-a" });
    const b = await createUser({ username: "priv-b" });
    await updateNotificationPreferences(b, [{ type: "NEW_MESSAGE", inApp: true, email: true }]);
    const conv = await startConversation(a, b.id);
    await sendMessage(a, conv, "My private phone number is 555-0100");

    const { items } = await listNotifications(b);
    const name = (await db.profile.findUnique({ where: { userId: a.id } }))!.displayName;
    expect(items[0]).toMatchObject({ type: "NEW_MESSAGE", text: messageNotificationText(name) });
    expect(at(items, 0).text).not.toContain("555-0100");

    await queueNotificationDigests();
    await drainJobs();
    const email = await db.emailOutbox.findFirstOrThrow({ where: { to: b.email, kind: "notification-digest" } });
    expect(email.status).toBe("LOGGED");
    expect(email.text).toContain(messageNotificationText(name));
    expect(email.text).not.toContain("555-0100");
  });

  it("keeps a conversation readable but closed after the other member deletes their account", async () => {
    const a = await createUser({ username: "gone-a" });
    const b = await createUser({ username: "gone-b" });
    const conv = await startConversation(a, b.id);
    await sendMessage(a, conv, "Are you still around?");
    await sendMessage(b, conv, "Leaving soon");
    await deleteAccountNow(b, "correct horse battery");

    const view = await getConversation(a, conv);
    expect(view.other).toBeNull();
    expect(view.canSend).toBe(false);
    expect(view.messages.map((m) => m.body)).toEqual(["Are you still around?"]);
    expect(otherMemberName(view.other)).toBe("Deleted member");
    const item = at(await listConversations(a), 0);
    expect(item.id).toBe(conv);
    expect(otherMemberName(item.other)).toBe("Deleted member");
    expect(await messagesSince(a, conv, new Date(0))).toHaveLength(1);
    await expect(sendMessage(a, conv, "hello?")).rejects.toMatchObject({ code: "VALIDATION", message: "This account has been deleted." });
  });

  it("labels a tombstoned or deactivated member and disables sending", async () => {
    const a = await createUser({ username: "tomb-a" });
    const b = await createUser({ username: "tomb-b" });
    const c = await createUser({ username: "tomb-c" });
    const withB = await startConversation(a, b.id);
    const withC = await startConversation(a, c.id);
    // A deleted user whose participant row survives (the user row is a tombstone without a profile).
    await db.profile.delete({ where: { userId: b.id } });
    await db.user.update({ where: { id: b.id }, data: { status: "DELETED", username: `deleted-${b.id}` } });
    await db.profile.update({ where: { userId: c.id }, data: { avatarKey: "avatars/tomb-c.webp" } });
    await deactivateAccount(c, "correct horse battery");

    const viewB = await getConversation(a, withB);
    expect(viewB.canSend).toBe(false);
    expect(otherMemberName(viewB.other)).toBe("Deleted member");
    await expect(sendMessage(a, withB, "hi")).rejects.toMatchObject({ code: "VALIDATION" });

    const viewC = await getConversation(a, withC);
    expect(viewC.canSend).toBe(false);
    expect(otherMemberName(viewC.other)).toBe("Unavailable member");
    // Profile data of an inactive member never leaves the server.
    const listedC = (await listConversations(a)).find((i) => i.id === withC);
    expect(listedC?.other).toMatchObject({ status: "DEACTIVATED", username: null, profile: null });
    expect(JSON.stringify(listedC)).not.toContain("avatars/tomb-c.webp");
    await expect(sendMessage(a, withC, "hi")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("closes a conversation while the other member's deletion is pending, and reopens it if they restore the account", async () => {
    const a = await createUser({ username: "grace-a" });
    const b = await createUser({ username: "grace-b" });
    const conv = await startConversation(a, b.id);
    await sendMessage(b, conv, "Thinking of leaving");
    await requestAccountDeletion(b, "correct horse battery");

    // During the grace period nothing is erased yet: the thread is intact but closed.
    const pending = await getConversation(a, conv);
    expect(pending.canSend).toBe(false);
    expect(pending.other).toMatchObject({ status: "DEACTIVATED", username: null, profile: null });
    expect(otherMemberName(pending.other)).toBe("Unavailable member");
    expect(pending.messages.map((m) => m.body)).toEqual(["Thinking of leaving"]);
    await expect(sendMessage(a, conv, "wait!")).rejects.toMatchObject({ code: "VALIDATION" });

    await drainJobs();
    const mail = await db.emailOutbox.findFirstOrThrow({ where: { userId: b.id, kind: "account-deletion" } });
    const token = decodeURIComponent(mail.text.match(/\/restore-account\?token=([A-Za-z0-9_-]+)/)![1]!);
    await cancelAccountDeletion(token);
    const restored = await getConversation(a, conv);
    expect(restored.canSend).toBe(true);
    expect(otherMemberName(restored.other)).not.toBe("Unavailable member");
    await sendMessage(a, conv, "Welcome back");
  });
});

describe("notifications", () => {
  beforeEach(resetDb);

  it("respects preferences and queues email digests", async () => {
    const a = await createUser();
    const b = await createUser();
    await updateNotificationPreferences(b, [
      { type: "CONNECTION_REQUEST", inApp: true, email: true },
      { type: "CONNECTION_ACCEPTED", inApp: false, email: false },
    ]);
    await sendConnectionRequest(a, b.id);
    expect(await unreadNotificationCount(b.id)).toBe(1);
    const { items } = await listNotifications(b);
    expect(items[0]).toMatchObject({ type: "CONNECTION_REQUEST", href: "/network/requests" });
    expect(await db.notification.count({ where: { userId: b.id, emailStatus: "QUEUED" } })).toBe(1);

    const r = await queueNotificationDigests();
    expect(r.users).toBe(1);
    expect(await db.emailOutbox.count({ where: { to: b.email, kind: "notification-digest" } })).toBe(1);
    await drainJobs(); // the send-email job delivers the digest
    expect(await db.notification.count({ where: { userId: b.id, emailStatus: "QUEUED" } })).toBe(0);
    expect(await db.notification.count({ where: { userId: b.id, emailStatus: "LOGGED" } })).toBe(1);

    await markAllNotificationsRead(b);
    expect(await unreadNotificationCount(b.id)).toBe(0);
    // In-app disabled for this type: no row is created.
    await updateNotificationPreferences(a, [{ type: "CONNECTION_ACCEPTED", inApp: false, email: false }]);
    await respondToConnectionRequest(b, a.id, true);
    expect(await db.notification.count({ where: { userId: a.id, type: "CONNECTION_ACCEPTED" } })).toBe(0);
  });

  it("marks one notification read and returns only its stored same-origin target", async () => {
    const a = await createUser();
    const b = await createUser();
    await sendConnectionRequest(a, b.id);
    const row = await db.notification.findFirstOrThrow({ where: { userId: b.id } });
    // Another user cannot read or mark someone else's notification.
    expect(await markNotificationRead(a, row.id)).toBeNull();
    expect(await unreadNotificationCount(b.id)).toBe(1);
    expect(await markNotificationRead(b, row.id)).toBe("/network/requests");
    expect(await unreadNotificationCount(b.id)).toBe(0);
    // Already read: still navigates to the stored target.
    expect(await markNotificationRead(b, row.id)).toBe("/network/requests");
    expect(await markNotificationRead(b, "missing")).toBeNull();
    // A stored href that would leave the site falls back to the notifications page.
    for (const href of ["/\\evil.example", "//evil.example", "/\t/evil.example", "/\n/evil.example", "/\r/evil.example", "https://evil.example"]) {
      await db.notification.update({ where: { id: row.id }, data: { href } });
      expect(await markNotificationRead(b, row.id)).toBe("/notifications");
    }
  });
});

describe("organizations, roles and invitations", () => {
  beforeEach(resetDb);

  it("manages roles, publishing as the organization and ownership rules", async () => {
    const owner = await createUser({ username: "org-owner" });
    const ed = await createUser({ username: "org-editor" });
    const mem = await createUser({ username: "org-member" });
    const org = await createOrganization(owner, { name: "Acme", slug: "acme-co", type: "COMPANY", tags: ["Design"] });
    const inv1 = await inviteToOrganization(owner, org.id, { username: "org-editor", role: "EDITOR" });
    const inv2 = await inviteToOrganization(owner, org.id, { username: "org-member", role: "MEMBER" });
    await respondToInvitation(ed, inv1.id, true);
    await respondToInvitation(mem, inv2.id, false);
    await expect(respondToInvitation(mem, inv2.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Editors publish as the org; members/outsiders can't.
    await createPost(ed, { actingAs: `org:${org.id}`, type: "TEXT", body: "Hello from Acme", imageKeys: [] });
    await expect(resolveActingAs(mem, `org:${org.id}`)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Editors can't manage members; owners can't be demoted by others.
    await expect(updateOrgMemberRole(ed, org.id, owner.id, "MEMBER")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(removeOrgMember(owner, org.id, owner.id)).rejects.toMatchObject({ code: "VALIDATION" });
    const inv3 = await inviteToOrganization(owner, org.id, { username: "org-member", role: "ADMIN" });
    await cancelInvitation(owner, inv3.id);
    expect((await db.invitation.findUnique({ where: { id: inv3.id } }))?.status).toBe("CANCELED");
    await updateOrgMemberRole(owner, org.id, ed.id, "ADMIN");
    expect((await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: org.id, userId: ed.id } } }))?.role).toBe("ADMIN");
  });

  it("delegates project ownership to org admins; org projects can't be transferred to a member", async () => {
    const owner = await createUser();
    const orgAdmin = await createUser({ username: "orgadmin" });
    const org = await createOrganization(owner, { name: "Beta", slug: "beta-co", type: "STARTUP", tags: [] });
    const inv = await inviteToOrganization(owner, org.id, { username: "orgadmin", role: "ADMIN" });
    await respondToInvitation(orgAdmin, inv.id, true);
    const p = await createProject(owner, { name: "Gamma", slug: "gamma-p", summary: "Org-owned project summary", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, organizationId: org.id, tech: [], topics: [] });
    // Org admin acts as project owner without being a direct member.
    await createPost(orgAdmin, { actingAs: `project:${p.id}`, type: "PROJECT_UPDATE", body: "Delegated update", imageKeys: [] });
    const member = await createUser();
    await db.projectMember.create({ data: { projectId: p.id, userId: member.id, role: "ADMIN" } });
    // The organization owns the project, so ownership can't be handed to a member.
    await expect(transferProjectOwnership(owner, p.id, member.id)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(transferProjectOwnership(orgAdmin, p.id, member.id)).rejects.toMatchObject({ code: "VALIDATION" });
    // Only an owner can remove a project admin: the org admin can, as delegated owner.
    await removeProjectMember(orgAdmin, p.id, member.id);
    expect(await db.projectMember.findUnique({ where: { projectId_userId: { projectId: p.id, userId: member.id } } })).toBeNull();
  });

  it("voids an invitation whose inviter was removed before it was accepted", async () => {
    const owner = await createUser();
    const admin = await createUser({ username: "inv-admin" });
    const invitee = await createUser({ username: "inv-invitee" });
    const org = await createOrganization(owner, { name: "Delta", slug: "delta-co", type: "COMPANY", tags: [] });
    await respondToInvitation(admin, (await inviteToOrganization(owner, org.id, { username: "inv-admin", role: "ADMIN" })).id, true);
    const inv = await inviteToOrganization(admin, org.id, { username: "inv-invitee", role: "EDITOR" });
    await removeOrgMember(owner, org.id, admin.id);

    await expect(respondToInvitation(invitee, inv.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await db.invitation.findUnique({ where: { id: inv.id } }))?.status).toBe("CANCELED");
    expect(await db.organizationMember.count({ where: { organizationId: org.id, userId: invitee.id } })).toBe(0);
    // Voided for good: a retry finds nothing to accept.
    await expect(respondToInvitation(invitee, inv.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("voids an invitation whose inviter was demoted below the invited role", async () => {
    const owner = await createUser();
    const admin = await createUser({ username: "pinv-admin" });
    const invitee = await createUser({ username: "pinv-invitee" });
    const p = await createProject(owner, { name: "Epsilon", slug: "epsilon-p", summary: "A project to test invitations", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await db.projectMember.create({ data: { projectId: p.id, userId: admin.id, role: "ADMIN" } });
    const inv = await inviteToProject(admin, p.id, { username: "pinv-invitee", role: "EDITOR" });
    await updateProjectMember(owner, p.id, admin.id, { role: "EDITOR" });

    await expect(respondToInvitation(invitee, inv.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await db.invitation.findUnique({ where: { id: inv.id } }))?.status).toBe("CANCELED");
    expect(await db.projectMember.count({ where: { projectId: p.id, userId: invitee.id } })).toBe(0);
  });

  it("voids an invitation whose inviter was suspended", async () => {
    const owner = await createUser();
    const admin = await createUser({ username: "sinv-admin" });
    const invitee = await createUser({ username: "sinv-invitee" });
    const org = await createOrganization(owner, { name: "Eta", slug: "eta-co", type: "COMPANY", tags: [] });
    await respondToInvitation(admin, (await inviteToOrganization(owner, org.id, { username: "sinv-admin", role: "ADMIN" })).id, true);
    const inv = await inviteToOrganization(admin, org.id, { username: "sinv-invitee", role: "MEMBER" });
    await db.user.update({ where: { id: admin.id }, data: { status: "SUSPENDED" } });

    await expect(respondToInvitation(invitee, inv.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await db.invitation.findUnique({ where: { id: inv.id } }))?.status).toBe("CANCELED");
    expect(await db.organizationMember.count({ where: { organizationId: org.id, userId: invitee.id } })).toBe(0);
  });

  it("still lets the invitee decline, and accepts while the inviter keeps the right", async () => {
    const owner = await createUser();
    const admin = await createUser({ username: "kinv-admin" });
    const a = await createUser({ username: "kinv-a" });
    const b = await createUser({ username: "kinv-b" });
    const org = await createOrganization(owner, { name: "Zeta", slug: "zeta-co", type: "COMPANY", tags: [] });
    await respondToInvitation(admin, (await inviteToOrganization(owner, org.id, { username: "kinv-admin", role: "ADMIN" })).id, true);
    const invA = await inviteToOrganization(admin, org.id, { username: "kinv-a", role: "MEMBER" });
    const invB = await inviteToOrganization(admin, org.id, { username: "kinv-b", role: "EDITOR" });
    await respondToInvitation(a, invA.id, true);
    expect((await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: org.id, userId: a.id } } }))?.role).toBe("MEMBER");
    // Suspension doesn't cancel the invitation up front (removal does, see below): declining still works.
    await db.user.update({ where: { id: admin.id }, data: { status: "SUSPENDED" } });
    await respondToInvitation(b, invB.id, false);
    expect((await db.invitation.findUnique({ where: { id: invB.id } }))?.status).toBe("DECLINED");
  });
});

describe("invitation cancellation on demotion or removal (SEC-19)", () => {
  beforeEach(resetDb);

  const status = async (id: string) => (await db.invitation.findUniqueOrThrow({ where: { id } })).status;

  it("cancels an org admin's pending invitations when they are demoted, and audits it", async () => {
    const owner = await createUser();
    const admin = await createUser();
    const invitee = await createUser();
    const org = await createOrganization(owner, { name: "Theta", slug: "theta-co", type: "COMPANY", tags: [] });
    await respondToInvitation(admin, (await inviteToOrganization(owner, org.id, { username: admin.username, role: "ADMIN" })).id, true);
    const byAdmin = await inviteToOrganization(admin, org.id, { username: invitee.username, role: "EDITOR" });
    const byOwner = await inviteToOrganization(owner, org.id, { username: (await createUser()).username, role: "EDITOR" });

    await updateOrgMemberRole(owner, org.id, admin.id, "EDITOR");

    expect(await status(byAdmin.id)).toBe("CANCELED");
    // Only the demoted member's invitations are touched.
    expect(await status(byOwner.id)).toBe("PENDING");
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "invitation.canceled_inviter_lost_rights" } });
    expect(log).toMatchObject({ actorId: owner.id, entityType: "Organization", entityId: org.id, metadata: { inviterId: admin.id, invitationIds: [byAdmin.id] } });
    await expect(respondToInvitation(invitee, byAdmin.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("cancels the invitations an org admin sent for the org's projects when they leave", async () => {
    const owner = await createUser();
    const admin = await createUser();
    const invitee = await createUser();
    const org = await createOrganization(owner, { name: "Iota", slug: "iota-co", type: "COMPANY", tags: [] });
    await respondToInvitation(admin, (await inviteToOrganization(owner, org.id, { username: admin.username, role: "ADMIN" })).id, true);
    const p = await createProject(owner, { name: "Kappa", slug: "kappa-p", summary: "Org-owned project summary", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, organizationId: org.id, tech: [], topics: [] });
    const inv = await inviteToProject(admin, p.id, { username: invitee.username, role: "EDITOR" });

    await removeOrgMember(admin, org.id, admin.id);

    expect(await status(inv.id)).toBe("CANCELED");
  });

  it("cancels a project admin's invitations on removal, and only the ones a former owner can no longer grant on transfer", async () => {
    const owner = await createUser();
    const admin = await createUser();
    const next = await createUser();
    const p = await createProject(owner, { name: "Lambda", slug: "lambda-p", summary: "A project to test invitations", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await db.projectMember.createMany({ data: [{ projectId: p.id, userId: admin.id, role: "ADMIN" }, { projectId: p.id, userId: next.id, role: "EDITOR" }] });
    const byAdmin = await inviteToProject(admin, p.id, { username: (await createUser()).username, role: "MEMBER" });
    await removeProjectMember(owner, p.id, admin.id);
    expect(await status(byAdmin.id)).toBe("CANCELED");

    const asAdmin = await inviteToProject(owner, p.id, { username: (await createUser()).username, role: "ADMIN" });
    const asEditor = await inviteToProject(owner, p.id, { username: (await createUser()).username, role: "EDITOR" });
    await transferProjectOwnership(owner, p.id, next.id);
    // Now an ADMIN, the former owner can still invite editors but not admins.
    expect(await status(asAdmin.id)).toBe("CANCELED");
    expect(await status(asEditor.id)).toBe("PENDING");
  });

  it("keeps the invitations of a member whose role change still lets them grant them", async () => {
    const owner = await createUser();
    const admin = await createUser();
    const p = await createProject(owner, { name: "Mu", slug: "mu-p", summary: "A project to test invitations", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await db.projectMember.create({ data: { projectId: p.id, userId: admin.id, role: "ADMIN" } });
    const inv = await inviteToProject(admin, p.id, { username: (await createUser()).username, role: "MEMBER" });
    await updateProjectMember(owner, p.id, admin.id, { title: "Lead" });
    expect(await status(inv.id)).toBe("PENDING");
  });
});

describe("invitation expiry (SEC-19)", () => {
  beforeEach(resetDb);

  it("expires invitations INVITATION_EXPIRY_DAYS after they are sent", async () => {
    const owner = await createUser();
    const invitee = await createUser();
    const org = await createOrganization(owner, { name: "Nu", slug: "nu-co", type: "COMPANY", tags: [] });
    const before = Date.now();
    const inv = await inviteToOrganization(owner, org.id, { username: invitee.username, role: "MEMBER" });
    const days = (inv.expiresAt.getTime() - before) / 86_400_000;
    expect(INVITATION_EXPIRY_DAYS).toBe(14);
    expect(days).toBeGreaterThan(13.99);
    expect(days).toBeLessThan(14.01);
  });

  it("refuses to accept an expired invitation, lists it as expired, lets the invitee dismiss it and the team re-invite", async () => {
    const owner = await createUser();
    const invitee = await createUser();
    const org = await createOrganization(owner, { name: "Xi", slug: "xi-co", type: "COMPANY", tags: [] });
    const inv = await inviteToOrganization(owner, org.id, { username: invitee.username, role: "EDITOR" });
    await db.invitation.update({ where: { id: inv.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    await expect(respondToInvitation(invitee, inv.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await db.organizationMember.count({ where: { organizationId: org.id, userId: invitee.id } })).toBe(0);
    expect((await listMyInvitations(invitee)).map((i) => ({ id: i.id, expired: i.expired }))).toEqual([{ id: inv.id, expired: true }]);
    const { org: managed } = await getOrganizationForManage(owner, "xi-co");
    expect(managed.invitations.map((i) => ({ id: i.id, expired: i.expired }))).toEqual([{ id: inv.id, expired: true }]);

    // A new invitation replaces the expired one (one pending invitation per person and team).
    const again = await inviteToOrganization(owner, org.id, { username: invitee.username, role: "EDITOR" });
    expect((await db.invitation.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("CANCELED");
    expect((await listMyInvitations(invitee)).map((i) => ({ id: i.id, expired: i.expired }))).toEqual([{ id: again.id, expired: false }]);
    await respondToInvitation(invitee, again.id, true);
    expect((await db.organizationMember.findUniqueOrThrow({ where: { organizationId_userId: { organizationId: org.id, userId: invitee.id } } })).role).toBe("EDITOR");
  });

  it("lets the invitee decline an expired invitation", async () => {
    const owner = await createUser();
    const invitee = await createUser();
    const p = await createProject(owner, { name: "Omicron", slug: "omicron-p", summary: "A project to test invitations", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    const inv = await inviteToProject(owner, p.id, { username: invitee.username, role: "MEMBER" });
    await db.invitation.update({ where: { id: inv.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await respondToInvitation(invitee, inv.id, false);
    expect((await db.invitation.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("DECLINED");
  });
});
