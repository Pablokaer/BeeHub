import "server-only";
import { db } from "./db";
import { env } from "./env";
import { NotFoundError } from "./errors";
import { mediaUrl } from "@/lib/media";
import { normalizeAddress } from "./mail/suppression";
import type { Actor } from "./auth/types";
import { required } from "@/lib/invariant";

/** Bumped when the export layout changes, so people (and tools) reading old files can tell. */
export const EXPORT_FORMAT_VERSION = 3;

/**
 * Audit actions taken by others on the user's account that the export shows. Anything else written about
 * the user by another member stays out (it would reveal, for example, who blocked them).
 */
export const ACCOUNT_EVENT_ACTIONS = [
  "moderation.user_suspended",
  "moderation.user_restored",
  "moderation.suspend_user", // a report on the user resolved by suspending them
  "moderation.restore",
] as const;

const tagName = { select: { tag: { select: { name: true } } } } as const;
const username = { select: { username: true } } as const;
const partnershipFields = {
  id: true, status: true, message: true, projectAId: true, orgAId: true, projectBId: true, orgBId: true,
  createdAt: true, respondedAt: true, endedAt: true,
} as const;
const invitationFields = {
  id: true, type: true, projectId: true, organizationId: true, role: true, title: true, message: true,
  status: true, createdAt: true, expiresAt: true, respondedAt: true,
} as const;

/**
 * Data portability (LGPD art. 18 / GDPR art. 15 and 20): everything we hold about the user, as JSON.
 *
 * What goes in, and what is deliberately left out (secrets, hashes, other people's private data), is
 * decided per model and per User field in `account-export-policy.ts`; a schema-driven test fails when a
 * new model or User relation has no decision. Uploaded files are listed under `media` with their
 * metadata and an absolute /api/media URL, which serves the file to its owner when signed in.
 */
export async function exportAccountData(actor: Actor) {
  const found = await db.user.findUnique({
    where: { id: actor.id },
    select: {
      id: true, email: true, pendingEmail: true, username: true, role: true, status: true,
      createdAt: true, updatedAt: true, emailVerifiedAt: true, lastLoginAt: true,
      termsVersion: true, termsAcceptedAt: true, privacyVersion: true, privacyAcceptedAt: true, ageConfirmedAt: true, ageConfirmedMinimum: true, locale: true,
      deletionScheduledFor: true, suspendedAt: true, suspensionReason: true,
      handle: { select: { handle: true } },
      profile: true,
      skills: { select: { kind: true, tag: { select: { name: true } } } },
      experiences: true,
      educations: true,
      externalAccounts: { select: { provider: true, providerAccountId: true, createdAt: true } },
      notificationPrefs: { select: { type: true, inApp: true, email: true } },
      orgMemberships: { select: { role: true, title: true, createdAt: true, organization: { select: { id: true, name: true, slug: true } } } },
      projectMemberships: { select: { role: true, title: true, joinedAt: true, opportunityId: true, project: { select: { id: true, name: true, slug: true } } } },
      createdOrganizations: { include: { tags: tagName } },
      createdProjects: { include: { tags: { select: { kind: true, tag: { select: { name: true } } } }, images: { select: { key: true, caption: true, position: true } } } },
      createdOpportunities: { include: { tags: { select: { kind: true, tag: { select: { name: true } } } } } },
      filledOpportunities: { select: { id: true, title: true, projectId: true, organizationId: true, closedAt: true } },
      posts: { include: { images: { select: { key: true, alt: true, position: true } }, tags: tagName } },
      comments: true,
      reactions: { select: { postId: true, type: true, createdAt: true } },
      savedPosts: { select: { postId: true, createdAt: true } },
      mentions: { select: { postId: true, commentId: true, handle: true } },
      applications: {
        include: {
          opportunity: { select: { title: true } },
          // The applicant's own status history; reviewers' notes and identities stay with the reviewers.
          events: { orderBy: { createdAt: "asc" }, select: { fromStatus: true, toStatus: true, createdAt: true } },
        },
      },
      applicationEvents: { select: { applicationId: true, fromStatus: true, toStatus: true, note: true, createdAt: true } },
      invitationsReceived: { select: { ...invitationFields, inviter: username } },
      invitationsSent: { select: { ...invitationFields, invitee: username } },
      partnershipsRequested: { select: partnershipFields },
      partnershipsResponded: { select: partnershipFields },
      following: { select: { userId: true, organizationId: true, projectId: true, status: true, createdAt: true } },
      followers: { select: { status: true, createdAt: true, follower: username } },
      // Only blocks the user made: who blocked them is the other member's private choice.
      blocksMade: { select: { createdAt: true, blocked: username } },
      // Every message in the user's conversations, sent and received: the user already holds those copies.
      // Messages removed by moderation are deleted outright, so none of them remain here.
      conversations: {
        select: {
          conversationId: true, joinedAt: true, lastReadAt: true,
          conversation: {
            select: {
              participants: { where: { userId: { not: actor.id } }, select: { user: username } },
              messages: { orderBy: { createdAt: "asc" }, select: { id: true, senderId: true, sender: username, body: true, createdAt: true } },
            },
          },
        },
      },
      notifications: { select: { id: true, type: true, text: true, href: true, readAt: true, emailStatus: true, createdAt: true } },
      reportsFiled: { select: { id: true, targetType: true, targetId: true, reason: true, details: true, status: true, createdAt: true, resolvedAt: true } },
      // The user's appeals of moderation decisions, with the reviewer's note but not who reviewed them.
      appeals: { select: { id: true, targetType: true, targetId: true, message: true, status: true, createdAt: true, resolvedAt: true, resolutionNote: true } },
      sessions: { select: { createdAt: true, lastSeenAt: true, expiresAt: true, ip: true, userAgent: true } },
      // What the user did (sign-ins, password changes, ...), with the IP, browser and request id it came from.
      auditLogs: { orderBy: { createdAt: "asc" }, select: { action: true, entityType: true, entityId: true, ip: true, userAgent: true, requestId: true, createdAt: true } },
      // Activation funnel (PROD-01): the first time the user reached each step.
      funnelEvents: { orderBy: { createdAt: "asc" }, select: { type: true, createdAt: true } },
      mediaAssets: { orderBy: { createdAt: "asc" }, select: { key: true, mimeType: true, sizeBytes: true, width: true, height: true, createdAt: true } },
      // Two-factor status only: the TOTP secret and the recovery code hashes are never exported.
      twoFactor: { select: { enabledAt: true, createdAt: true } },
      _count: { select: { recoveryCodes: { where: { usedAt: null } } } },
    },
  });
  if (!found) throw new NotFoundError();
  const { mediaAssets, twoFactor: tf, _count, ...user } = found;
  const twoFactor = {
    enabled: !!tf?.enabledAt,
    enabledAt: tf?.enabledAt ?? null,
    recoveryCodesLeft: tf?.enabledAt ? _count.recoveryCodes : 0,
  };

  const [connections, accountEvents, emails, emailSuppressions] = await Promise.all([
    db.connection.findMany({
      where: { OR: [{ userAId: actor.id }, { userBId: actor.id }] },
      select: {
        userAId: true, userBId: true, requesterId: true, status: true, message: true, createdAt: true, respondedAt: true,
        userA: username, userB: username,
      },
    }),
    // Events about the account done by someone else (a moderator, a failed sign-in): when and what,
    // without the other person's identity or IP. An allowlist, because other members' audit rows about the
    // user (user.blocked, a dismissed report...) are their private data.
    db.auditLog.findMany({
      where: {
        entityType: { in: ["User", "USER"] }, entityId: actor.id, action: { in: [...ACCOUNT_EVENT_ACTIONS] },
        OR: [{ actorId: null }, { actorId: { not: actor.id } }],
      },
      orderBy: { createdAt: "asc" },
      select: { action: true, createdAt: true },
    }),
    // Emails sent to the user. Bodies are left out: in development they hold single-use links.
    db.emailOutbox.findMany({
      where: { userId: actor.id },
      orderBy: { createdAt: "asc" },
      select: { kind: true, to: true, subject: true, status: true, createdAt: true, sentAt: true },
    }),
    db.emailSuppression.findMany({
      where: { address: normalizeAddress(found.email) },
      select: { address: true, reason: true, source: true, createdAt: true },
    }),
  ]);

  const media = mediaAssets.map((asset) => ({ ...asset, url: new URL(required(mediaUrl(asset.key), "media asset key"), env().APP_URL).toString() }));
  return {
    format: { name: "beehub-account-export", version: EXPORT_FORMAT_VERSION },
    exportedAt: new Date().toISOString(),
    user,
    twoFactor,
    connections,
    accountEvents,
    emails,
    emailSuppressions,
    media,
  };
}
