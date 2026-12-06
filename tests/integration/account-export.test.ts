import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { exportAccountData } from "@/server/account-export";
import { MODELS, USER_FIELDS } from "@/server/account-export-policy";
import { audit } from "@/server/audit";
import { blockUser } from "@/server/social/graph";
import { RATE_RULES } from "@/server/security/rate-limit";
import { createUser, resetDb, type TestUser } from "../helpers";
import { at } from "@/lib/invariant";

const session = vi.hoisted(() => ({ viewer: null as unknown }));
vi.mock("@/server/auth/viewer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth/viewer")>()),
  requireViewer: async () => session.viewer,
}));

/** Follows a policy path (`user.posts[].images`) and returns false when a step is missing or a list is empty. */
function hasPath(data: unknown, path: string): boolean {
  let node: unknown = data;
  for (const step of path.split(".")) {
    const list = step.endsWith("[]");
    const key = list ? step.slice(0, -2) : step;
    if (node === null || typeof node !== "object" || !(key in node)) return false;
    node = (node as Record<string, unknown>)[key];
    if (list) {
      if (!Array.isArray(node) || node.length === 0) return false;
      node = node[0];
    }
  }
  return node !== undefined && !(Array.isArray(node) && node.length === 0);
}

/** One row of every kind of data the user can have, plus another member's private data around it. */
async function seedEverything(me: TestUser, other: TestUser) {
  await db.user.update({ where: { id: me.id }, data: { pendingEmail: `new-${me.email}`, locale: "pt-BR" } });
  const tag = await db.tag.create({ data: { slug: "rust", name: "Rust" } });
  await db.userTag.create({ data: { userId: me.id, tagId: tag.id, kind: "SKILL" } });
  await db.experience.create({ data: { userId: me.id, title: "Engineer", company: "Acme", startDate: new Date("2020-01-01") } });
  await db.education.create({ data: { userId: me.id, school: "USP" } });
  await db.externalAccount.create({ data: { userId: me.id, provider: "github", providerAccountId: "gh-1" } });
  await db.notificationPreference.create({ data: { userId: me.id, type: "CONNECTION_REQUEST", email: true } });

  const org = await db.organization.create({ data: { slug: "my-org", name: "My Org", createdById: me.id, tags: { create: { tagId: tag.id } } } });
  await db.organizationMember.create({ data: { organizationId: org.id, userId: me.id, role: "OWNER" } });
  const project = await db.project.create({
    data: {
      slug: "my-project", name: "My Project", summary: "A project", createdById: me.id,
      tags: { create: { tagId: tag.id, kind: "TECH" } }, images: { create: { key: "2026/project-image-key-aaaaaaaa.webp" } },
    },
  });
  await db.projectMember.create({ data: { projectId: project.id, userId: me.id, role: "OWNER" } });
  const otherProject = await db.project.create({ data: { slug: "their-project", name: "Their Project", summary: "Theirs", createdById: other.id } });
  await db.opportunity.create({
    data: { title: "Need a designer", description: "d", category: "DESIGN", collaborationType: "VOLUNTEER", createdById: me.id, projectId: project.id, filledById: me.id, tags: { create: { tagId: tag.id, kind: "SKILL" } } },
  });
  const theirOpp = await db.opportunity.create({ data: { title: "Need a dev", description: "d", category: "ENGINEERING", collaborationType: "PAID", createdById: other.id, projectId: otherProject.id } });
  const application = await db.application.create({ data: { opportunityId: theirOpp.id, applicantId: me.id, message: "Pick me" } });
  await db.applicationEvent.create({ data: { applicationId: application.id, actorId: me.id, toStatus: "RECEIVED" } });
  await db.applicationEvent.create({ data: { applicationId: application.id, actorId: other.id, fromStatus: "RECEIVED", toStatus: "IN_REVIEW", note: "reviewer-private-note" } });
  await db.partnership.create({ data: { pairKey: "pk-1", projectAId: project.id, projectBId: otherProject.id, requestedById: me.id, respondedById: me.id } });
  await db.invitation.create({ data: { type: "PROJECT_MEMBER", projectId: otherProject.id, inviteeId: me.id, inviterId: other.id, expiresAt: new Date(Date.now() + 86_400_000) } });
  await db.invitation.create({ data: { type: "PROJECT_MEMBER", projectId: project.id, inviteeId: other.id, inviterId: me.id, expiresAt: new Date(Date.now() + 86_400_000) } });

  await db.post.create({ data: { authorId: me.id, body: "my post", tags: { create: { tagId: tag.id } }, images: { create: { key: "2026/post-image-key-aaaaaaaaaaa.webp" } } } });
  const theirPost = await db.post.create({ data: { authorId: other.id, body: "hi @me" } });
  await db.mention.create({ data: { postId: theirPost.id, handle: me.username, userId: me.id } });
  await db.comment.create({ data: { postId: theirPost.id, authorId: me.id, body: "my comment" } });
  await db.reaction.create({ data: { postId: theirPost.id, userId: me.id } });
  await db.savedPost.create({ data: { postId: theirPost.id, userId: me.id } });

  await db.follow.create({ data: { followerId: me.id, userId: other.id } });
  await db.follow.create({ data: { followerId: other.id, userId: me.id } });
  const [a, b] = me.id < other.id ? [me.id, other.id] : [other.id, me.id];
  await db.connection.create({ data: { userAId: a, userBId: b, requesterId: me.id, status: "ACCEPTED" } });
  await db.block.create({ data: { blockerId: me.id, blockedId: other.id } });
  await db.block.create({ data: { blockerId: other.id, blockedId: me.id } });

  const conversation = await db.conversation.create({ data: { pairKey: `${a}:${b}`, participants: { create: [{ userId: me.id }, { userId: other.id }] } } });
  await db.message.create({ data: { conversationId: conversation.id, senderId: me.id, body: "my message" } });
  await db.message.create({ data: { conversationId: conversation.id, senderId: other.id, body: "their message to me" } });

  await db.notification.create({ data: { userId: me.id, actorId: other.id, type: "CONNECTION_REQUEST", href: "/network", text: "wants to connect" } });
  await db.report.create({ data: { reporterId: me.id, targetType: "POST", targetId: theirPost.id, reason: "SPAM" } });
  await db.report.create({ data: { reporterId: other.id, targetType: "USER", targetId: me.id, reason: "SPAM", details: "their-private-report" } });

  await db.session.create({ data: { userId: me.id, tokenHash: "session-token-hash-value", expiresAt: new Date(Date.now() + 86_400_000), ip: "203.0.113.7" } });
  await db.authToken.create({ data: { userId: me.id, type: "PASSWORD_RESET", tokenHash: "auth-token-hash-value", expiresAt: new Date(Date.now() + 3_600_000) } });
  await audit({ actorId: me.id, action: "auth.login", entityType: "User", entityId: me.id, ip: "203.0.113.7" });
  await audit({ actorId: other.id, action: "suspend_user", entityType: "User", entityId: me.id, ip: "198.51.100.99" });
  await db.mediaAsset.create({ data: { ownerId: me.id, key: "2026/my-avatar-key-aaaaaaaaaaaa.webp", mimeType: "image/webp", sizeBytes: 1234, width: 400, height: 400 } });
  await db.emailOutbox.create({ data: { userId: me.id, to: me.email, kind: "password-reset", subject: "Reset", text: "https://app/reset?token=secret-link-token" } });
  await db.emailSuppression.create({ data: { address: me.email.toLowerCase(), reason: "BOUNCE", source: "test" } });
  await db.appeal.create({ data: { userId: me.id, targetType: "USER", targetId: me.id, message: "Please review my suspension." } });
  await db.twoFactor.create({ data: { userId: me.id, secret: "v1.totp-secret-ciphertext", enabledAt: new Date() } });
  await db.recoveryCode.createMany({ data: [{ userId: me.id, codeHash: "recovery-code-hash-one" }, { userId: me.id, codeHash: "recovery-code-hash-two", usedAt: new Date() }] });
}

describe("account data export", () => {
  beforeEach(resetDb);

  it("contains every dataset the policy says it exports", async () => {
    const me = await createUser({ username: "exporter" });
    const other = await createUser({ username: "neighbour" });
    await seedEverything(me, other);
    const data = await exportAccountData(me);
    const missing = Object.entries({ ...MODELS, ...USER_FIELDS })
      .flatMap(([name, d]) => ("export" in d && !hasPath(data, d.export) ? [`${name}: ${d.export}`] : []));
    expect(missing).toEqual([]);
    expect(data.user.username).toBe("exporter");
    expect(data.user.pendingEmail).toBe(`new-${me.email}`);
    expect(data.user.locale).toBe("pt-BR");
    expect(data.user.posts[0]?.body).toBe("my post");
    expect(data.twoFactor).toMatchObject({ enabled: true, enabledAt: expect.any(Date), recoveryCodesLeft: 1 });
    expect(data.format.version).toBeGreaterThan(1);
  });

  it("lists uploaded media with metadata and an absolute download URL", async () => {
    const me = await createUser();
    await db.mediaAsset.create({ data: { ownerId: me.id, key: "2026/my-avatar-key-aaaaaaaaaaaa.webp", mimeType: "image/webp", sizeBytes: 1234, width: 400, height: 400 } });
    const { media } = await exportAccountData(me);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ key: "2026/my-avatar-key-aaaaaaaaaaaa.webp", mimeType: "image/webp", sizeBytes: 1234 });
    expect(new URL(at(media, 0).url).pathname).toBe("/api/media/2026/my-avatar-key-aaaaaaaaaaaa.webp");
  });

  it("includes sign-in history with IPs, and events by others without their identity", async () => {
    const me = await createUser();
    const other = await createUser();
    await audit({ actorId: me.id, action: "auth.login", entityType: "User", entityId: me.id, ip: "203.0.113.7", userAgent: "MyBrowser/1.0", requestId: "req-own-12345678" });
    await audit({ actorId: other.id, action: "moderation.user_suspended", entityType: "User", entityId: me.id, ip: "198.51.100.99", userAgent: "ModeratorBrowser/9.9", requestId: "req-moderator-1234" });
    await blockUser(other, me.id);
    const data = await exportAccountData(me);
    expect(data.user.auditLogs).toContainEqual(expect.objectContaining({ action: "auth.login", ip: "203.0.113.7", userAgent: "MyBrowser/1.0", requestId: "req-own-12345678" }));
    // Only allowlisted events by others: a moderator's suspension shows, another member blocking the user doesn't.
    expect(data.accountEvents.map((e) => e.action)).toEqual(["moderation.user_suspended"]);
    expect(JSON.stringify(data)).not.toContain("user.blocked");
    // The moderator's IP, browser and request id stay out.
    for (const secret of ["198.51.100.99", "ModeratorBrowser/9.9", "req-moderator-1234"]) expect(JSON.stringify(data)).not.toContain(secret);
    expect(JSON.stringify(data)).not.toContain(other.id);
  });

  it("leaves out secrets and other members' private data", async () => {
    const me = await createUser({ username: "exporter" });
    const other = await createUser({ username: "neighbour" });
    await seedEverything(me, other);
    const json = JSON.stringify(await exportAccountData(me));
    for (const secret of [
      "scrypt$", "passwordHash", "tokenHash", "session-token-hash-value", "auth-token-hash-value", "secret-link-token",
      "reviewer-private-note", "their-private-report", "198.51.100.99",
      "totp-secret-ciphertext", "recovery-code-hash", "codeHash", "lastUsedStep",
    ]) {
      expect(json, secret).not.toContain(secret);
    }
  });

  it("includes the messages the user received as well as sent", async () => {
    const me = await createUser({ username: "exporter" });
    const other = await createUser({ username: "neighbour" });
    await seedEverything(me, other);
    const data = await exportAccountData(me);
    const bodies = data.user.conversations.flatMap((c) => c.conversation.messages.map((m) => m.body));
    expect(bodies).toEqual(["my message", "their message to me"]);
  });

  it("rate-limits the export route", async () => {
    const { GET } = await import("@/app/api/me/export/route");
    session.viewer = await createUser();
    for (let i = 0; i < RATE_RULES.dataExport.limit; i++) expect((await GET()).status).toBe(200);
    expect((await GET()).status).toBe(429);
  });
});
