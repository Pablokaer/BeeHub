import "server-only";
import { db } from "./db";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { isBlockedEitherWay } from "./authz";
import { areConnected, blockUser } from "./social/graph";
import { haveApplicationRelation } from "./applications";
import { notify } from "./notifications";
import { rateLimit } from "./security/rate-limit";
import { accountTrust, assertContentCaps, contentHash, contentSignals, duplicateMessageCount, flagIfSpam, limitedAccountRateLimit } from "./security/spam";
import { publishNewMessage } from "./realtime/message-hub";
import type { MessageCursor } from "@/lib/message-cursor";
import type { Actor } from "./auth/types";
import type { UserStatus } from "@/generated/prisma/enums";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/locales";
import { renderNotificationText } from "./notification-text";

/** The NEW_MESSAGE notification text: who wrote, never what (see sendMessage). */
/** The NEW_MESSAGE notification text, in English unless a locale is given (the notification itself is written in the recipient's). */
export const messageNotificationText = (senderName: string | null | undefined, locale: Locale = DEFAULT_LOCALE) =>
  renderNotificationText({ key: "message", values: { name: senderName } }, locale);

export const conversationKey = (a: string, b: string) => [a, b].sort().join(":");

const otherUserSelect = {
  id: true, username: true, status: true, role: true,
  profile: { select: { displayName: true, avatarKey: true, avatarArt: true, headline: true } },
} as const;

type OtherProfile = { displayName: string; avatarKey: string | null; avatarArt: string | null; headline: string | null };

/**
 * The other side of a conversation as callers see it. Handle and profile (name, avatar,
 * headline) are only exposed while the account is active.
 */
export type ConversationMember =
  | { id: string; status: "ACTIVE"; username: string; profile: OtherProfile | null }
  | { id: string; status: Exclude<UserStatus, "ACTIVE">; username: null; profile: null };

function sanitizeMember(user: { id: string; username: string; status: UserStatus; profile: OtherProfile | null }): ConversationMember {
  if (user.status === "ACTIVE") return { id: user.id, status: "ACTIVE", username: user.username, profile: user.profile };
  return { id: user.id, status: user.status, username: null, profile: null };
}

/**
 * How the other side of a conversation is labelled. `null` means their participant row
 * is gone (account deletion removes it), so the thread stays readable but one-sided.
 */
export function otherMemberName(other: ConversationMember | null) {
  if (!other || other.status === "DELETED") return "Deleted member";
  if (other.status !== "ACTIVE") return "Unavailable member";
  return other.profile?.displayName ?? other.username;
}

async function shareTeam(a: string, b: string) {
  const [p, o] = await Promise.all([
    db.projectMember.count({ where: { userId: a, project: { members: { some: { userId: b } } } } }),
    db.organizationMember.count({ where: { userId: a, organization: { members: { some: { userId: b } } } } }),
  ]);
  return p + o > 0;
}

export type MessagePermissionResult = { allowed: true } | { allowed: false; reason: string };

/**
 * Who can start a conversation: nobody blocked, recipient active, and the recipient's
 * setting allows it (everyone, or only connections/teammates/application contacts).
 * Existing conversations stay open unless someone blocks.
 */
export async function canMessage(senderId: string, recipientId: string): Promise<MessagePermissionResult> {
  if (senderId === recipientId) return { allowed: false, reason: "You can't message yourself." };
  const recipient = await db.user.findUnique({ where: { id: recipientId }, select: { status: true, profile: { select: { messagePermission: true } } } });
  if (!recipient || recipient.status !== "ACTIVE") return { allowed: false, reason: "This member is not available." };
  if (await isBlockedEitherWay(senderId, recipientId)) return { allowed: false, reason: "You can't message this member." };
  const existing = await db.conversation.findUnique({ where: { pairKey: conversationKey(senderId, recipientId) }, select: { id: true } });
  if (existing) return { allowed: true };
  if (recipient.profile?.messagePermission !== "CONNECTIONS") return { allowed: true };
  if (await areConnected(senderId, recipientId)) return { allowed: true };
  if (await haveApplicationRelation(senderId, recipientId)) return { allowed: true };
  if (await shareTeam(senderId, recipientId)) return { allowed: true };
  return { allowed: false, reason: "This member only accepts messages from their connections." };
}

export async function startConversation(actor: Actor, recipientId: string) {
  const permission = await canMessage(actor.id, recipientId);
  if (!permission.allowed) throw new ForbiddenError(permission.reason);
  const pairKey = conversationKey(actor.id, recipientId);
  const existing = await db.conversation.findUnique({ where: { pairKey }, select: { id: true } });
  if (existing) return existing.id;
  await rateLimit("newConversation", actor.id);
  // Limited accounts may only open a few conversations a day with members they aren't connected to.
  if (!(await areConnected(actor.id, recipientId))) await limitedAccountRateLimit(await accountTrust(actor), "conversation", actor.id);
  const conv = await db.conversation.upsert({
    where: { pairKey },
    create: { pairKey, participants: { create: [{ userId: actor.id }, { userId: recipientId }] } },
    update: {},
    select: { id: true },
  });
  return conv.id;
}

async function participantOrThrow(actor: Actor, conversationId: string) {
  const conv = await db.conversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true,
      participants: {
        select: {
          userId: true, lastReadAt: true,
          user: { select: otherUserSelect },
        },
      },
    },
  });
  if (!conv || !conv.participants.some((p) => p.userId === actor.id)) throw new NotFoundError("Conversation not found.");
  // Missing when the other member deleted their account.
  const other = conv.participants.find((p) => p.userId !== actor.id) ?? null;
  return { conv, other };
}

export async function sendMessage(actor: Actor, conversationId: string, body: string) {
  const { other } = await participantOrThrow(actor, conversationId);
  if (!other || other.user.status === "DELETED") throw new ValidationError("This account has been deleted.");
  if (other.user.status !== "ACTIVE") throw new ValidationError("This member is no longer available.");
  if (await isBlockedEitherWay(actor.id, other.userId)) throw new ForbiddenError("You can't message this member.");
  await rateLimit("message", actor.id);
  const trust = await accountTrust(actor);
  const signals = contentSignals(body);
  assertContentCaps(trust, signals, "message");
  await limitedAccountRateLimit(trust, "message", actor.id);
  const hash = contentHash(body);
  const duplicates = await duplicateMessageCount(actor.id, conversationId, hash);
  const now = new Date();
  const msg = await db.$transaction(async (tx) => {
    const m = await tx.message.create({ data: { conversationId, senderId: actor.id, body, contentHash: hash } });
    await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: now } });
    await tx.conversationParticipant.update({ where: { conversationId_userId: { conversationId, userId: actor.id } }, data: { lastReadAt: now } });
    return m;
  });
  // Private messages stay private: a suspected spammer is flagged as an account, not by message.
  await flagIfSpam({ type: "USER", id: actor.id }, actor.id, { ...signals, duplicates, trust });
  // Committed: wake the open streams of this conversation (the payload is only the id).
  await publishNewMessage(conversationId);
  // One unread notification per conversation is enough. It never quotes the message: notification
  // text is shown outside the conversation and mailed in digests, so private content stays here.
  const href = `/messages/${conversationId}`;
  const pending = await db.notification.count({ where: { userId: other.userId, type: "NEW_MESSAGE", href, readAt: null } });
  if (pending === 0) {
    const me = await db.profile.findUnique({ where: { userId: actor.id }, select: { displayName: true } });
    await notify({ userId: other.userId, type: "NEW_MESSAGE", actorId: actor.id, href, text: { key: "message", values: { name: me?.displayName } } });
  }
  return msg;
}

export async function listConversations(actor: Actor) {
  const rows = await db.conversationParticipant.findMany({
    where: { userId: actor.id },
    orderBy: { conversation: { lastMessageAt: "desc" } },
    take: 100,
    select: {
      lastReadAt: true,
      conversation: {
        select: {
          id: true, lastMessageAt: true,
          participants: {
            where: { userId: { not: actor.id } },
            select: { user: { select: otherUserSelect } },
          },
          messages: { orderBy: { createdAt: "desc" }, take: 1, select: { body: true, senderId: true, createdAt: true } },
        },
      },
    },
  });
  return rows
    .filter((r) => r.conversation.messages.length > 0 || true)
    .map((r) => {
      const last = r.conversation.messages[0] ?? null;
      const user = r.conversation.participants[0]?.user;
      const other = user ? sanitizeMember(user) : null;
      const unread = !!last && last.senderId !== actor.id && (!r.lastReadAt || r.lastReadAt < last.createdAt);
      return { id: r.conversation.id, other, last, unread, lastMessageAt: r.conversation.lastMessageAt };
    });
}

export async function getConversation(actor: Actor, conversationId: string, opts: { markRead?: boolean } = {}) {
  const { other } = await participantOrThrow(actor, conversationId);
  const messages = await db.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, body: true, senderId: true, createdAt: true },
  });
  if (opts.markRead !== false) await markConversationRead(actor, conversationId);
  if (!other) {
    return { id: conversationId, other: null, otherLastReadAt: null, messages: messages.reverse(), canSend: false, blocked: false, blockedByViewer: false, canBlock: false };
  }
  const [blocked, blockedByViewer, permission] = await Promise.all([
    isBlockedEitherWay(actor.id, other.userId),
    db.block.count({ where: { blockerId: actor.id, blockedId: other.userId } }).then((n) => n > 0),
    canMessage(actor.id, other.userId),
  ]);
  return {
    id: conversationId,
    other: sanitizeMember(other.user),
    otherLastReadAt: other.lastReadAt,
    messages: messages.reverse(),
    canSend: other.user.status === "ACTIVE" && !blocked && permission.allowed,
    blocked,
    // Only the viewer's own block is revealed: being blocked by the other side reads as a closed thread.
    blockedByViewer,
    // Staff accounts can't be blocked (blockUser); deleted accounts have nothing left to block.
    canBlock: !blockedByViewer && other.user.status !== "DELETED" && other.user.role === "USER",
  };
}

/**
 * Blocks the other participant from inside the thread. The conversation is resolved first, so a
 * non-participant gets the same "not found" as a missing id and the client never names the user.
 * The block then closes the thread for both sides (getConversation / sendMessage check it).
 */
export async function blockConversationMember(actor: Actor, conversationId: string) {
  const { other } = await participantOrThrow(actor, conversationId);
  if (!other || other.user.status === "DELETED") throw new ValidationError("This account has been deleted.");
  await blockUser(actor, other.userId);
}

export async function markConversationRead(actor: Actor, conversationId: string) {
  const now = new Date();
  await db.conversationParticipant.updateMany({ where: { conversationId, userId: actor.id }, data: { lastReadAt: now } });
  await db.notification.updateMany({ where: { userId: actor.id, type: "NEW_MESSAGE", href: `/messages/${conversationId}`, readAt: null }, data: { readAt: now } });
}

export const MESSAGES_PAGE = 100;
/**
 * `createdAt` is stamped before the insert commits, so a message stamped earlier can commit
 * after a later one the reader already passed. Each read therefore also re-reads this window
 * behind the cursor; callers drop ids they already have.
 */
export const MESSAGES_OVERLAP_MS = 2_000;

/**
 * Messages after the (createdAt, id) cursor, oldest first (used by the conversation view's
 * stream and polling), plus any in the overlap window behind it. A bare Date, or a cursor
 * without an id, compares on createdAt only. Only messages past the cursor mark it read.
 */
export async function messagesSince(actor: Actor, conversationId: string, after: Date | MessageCursor) {
  await participantOrThrow(actor, conversationId);
  const c = after instanceof Date ? { createdAt: after, id: null } : after;
  const select = { id: true, body: true, senderId: true, createdAt: true } as const;
  const orderBy = [{ createdAt: "asc" as const }, { id: "asc" as const }];
  const [overlap, fresh] = await Promise.all([
    c.createdAt.getTime() > 0
      ? db.message.findMany({
          where: {
            conversationId,
            createdAt: { gte: new Date(c.createdAt.getTime() - MESSAGES_OVERLAP_MS), lte: c.createdAt },
            ...(c.id ? { NOT: { createdAt: c.createdAt, id: { gt: c.id } } } : {}),
          },
          orderBy,
          take: MESSAGES_PAGE,
          select,
        })
      : [],
    db.message.findMany({
      where: c.id
        ? { conversationId, OR: [{ createdAt: { gt: c.createdAt } }, { createdAt: c.createdAt, id: { gt: c.id } }] }
        : { conversationId, createdAt: { gt: c.createdAt } },
      orderBy,
      take: MESSAGES_PAGE,
      select,
    }),
  ]);
  if (fresh.some((m) => m.senderId !== actor.id)) await markConversationRead(actor, conversationId);
  return [...overlap, ...fresh];
}

export async function unreadConversationCount(userId: string) {
  const rows = await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n
    FROM "ConversationParticipant" cp
    JOIN "Conversation" c ON c.id = cp."conversationId"
    WHERE cp."userId" = ${userId}
      AND EXISTS (
        SELECT 1 FROM "Message" m
        WHERE m."conversationId" = c.id AND m."senderId" <> ${userId}
          AND (cp."lastReadAt" IS NULL OR m."createdAt" > cp."lastReadAt")
      )`;
  return Number(rows[0]?.n ?? 0);
}
