import "server-only";
import type { NotificationType } from "@/generated/prisma/enums";
import { db, type Tx } from "./db";
import { safeRedirect } from "@/lib/safe-redirect";
import { isBlockedEitherWay } from "./authz";
import type { Actor } from "./auth/types";
import { recipientLocale, renderNotificationText, type NotificationText } from "./notification-text";

export type NotifyInput = {
  userId: string;
  type: NotificationType;
  actorId?: string | null;
  href: string;
  /** A fixed text, or a catalog key rendered in the recipient's saved language (src/server/notification-text.ts). */
  text: string | NotificationText;
};

/** Types that are off by default for in-app delivery (noisy). */
const DEFAULT_OFF = new Set<NotificationType>([]);

/**
 * Creates an in-app notification, honoring per-type preferences and blocks.
 * When the user opted into email for this type, the row is marked QUEUED so a future
 * email worker can deliver it (see docs/ARCHITECTURE.md → Notifications).
 */
export async function notify(input: NotifyInput, tx: Tx = db) {
  if (input.actorId && input.actorId === input.userId) return null;
  const recipient = await tx.user.findUnique({ where: { id: input.userId }, select: { status: true, locale: true } });
  if (!recipient || recipient.status !== "ACTIVE") return null;
  if (input.actorId && (await isBlockedEitherWay(input.actorId, input.userId, tx))) return null;
  const pref = await tx.notificationPreference.findUnique({
    where: { userId_type: { userId: input.userId, type: input.type } },
  });
  const inApp = pref ? pref.inApp : !DEFAULT_OFF.has(input.type);
  if (!inApp) return null;
  return tx.notification.create({
    data: {
      userId: input.userId,
      type: input.type,
      actorId: input.actorId ?? null,
      href: input.href,
      text: renderNotificationText(input.text, recipientLocale(recipient.locale)).slice(0, 280),
      emailStatus: pref?.email ? "QUEUED" : null,
    },
  });
}

export async function notifyMany(inputs: NotifyInput[], tx: Tx = db) {
  for (const i of inputs) await notify(i, tx);
}

/**
 * The same notification for many recipients, with the rules of `notify` (no self-notification, active
 * recipients only, no blocks either way, per-type preferences) checked in a few set queries instead
 * of four queries per recipient. Used by background fan-out. Returns the number created.
 */
export async function notifyBulk(input: Omit<NotifyInput, "userId">, userIds: string[]) {
  const ids = [...new Set(userIds)].filter((id) => id !== input.actorId);
  if (ids.length === 0) return 0;
  const actorId = input.actorId ?? null;
  const [active, blocks, prefs] = await Promise.all([
    db.user.findMany({ where: { id: { in: ids }, status: "ACTIVE" }, select: { id: true, locale: true } }),
    actorId
      ? db.block.findMany({
          where: { OR: [{ blockerId: actorId, blockedId: { in: ids } }, { blockedId: actorId, blockerId: { in: ids } }] },
          select: { blockerId: true, blockedId: true },
        })
      : Promise.resolve([]),
    db.notificationPreference.findMany({ where: { userId: { in: ids }, type: input.type }, select: { userId: true, inApp: true, email: true } }),
  ]);
  const localeOf = new Map(active.map((u) => [u.id, recipientLocale(u.locale)]));
  const textIn = new Map<string, string>();
  const textFor = (id: string) => {
    const locale = localeOf.get(id) ?? recipientLocale(null);
    let text = textIn.get(locale);
    if (text === undefined) textIn.set(locale, (text = renderNotificationText(input.text, locale).slice(0, 280)));
    return text;
  };
  const blocked = new Set(blocks.map((b) => (b.blockerId === actorId ? b.blockedId : b.blockerId)));
  const prefBy = new Map(prefs.map((p) => [p.userId, p]));
  const data = ids
    .filter((id) => localeOf.has(id) && !blocked.has(id))
    .filter((id) => {
      const pref = prefBy.get(id);
      return pref ? pref.inApp : !DEFAULT_OFF.has(input.type);
    })
    .map((id) => ({
      userId: id,
      type: input.type,
      actorId,
      href: input.href,
      text: textFor(id),
      emailStatus: prefBy.get(id)?.email ? ("QUEUED" as const) : null,
    }));
  if (data.length === 0) return 0;
  const { count } = await db.notification.createMany({ data });
  return count;
}

/** Of `userIds`, those who already have a notification of this type for this link (keeps retried jobs idempotent). */
export async function alreadyNotified(type: NotificationType, href: string, userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db.notification.findMany({ where: { userId: { in: userIds }, type, href }, select: { userId: true } });
  return new Set(rows.map((r) => r.userId));
}

export async function listNotifications(actor: Actor, opts: { cursor?: string; take?: number; unreadOnly?: boolean } = {}) {
  const take = opts.take ?? 30;
  const rows = await db.notification.findMany({
    where: { userId: actor.id, ...(opts.unreadOnly ? { readAt: null } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: {
      id: true, type: true, href: true, text: true, readAt: true, createdAt: true,
      actor: { select: { username: true, profile: { select: { displayName: true, avatarKey: true, avatarArt: true } } } },
    },
  });
  return { items: rows.slice(0, take), nextCursor: rows.length > take ? (rows[take - 1]?.id ?? null) : null };
}

export async function unreadNotificationCount(userId: string) {
  return db.notification.count({ where: { userId, readAt: null } });
}

/**
 * Marks one of the actor's notifications read and returns where it links to.
 * The target comes from the stored row, never from the client, and is still
 * normalized so only same-origin paths come back (null when not found).
 */
export async function markNotificationRead(actor: Actor, id: string): Promise<string | null> {
  const row = await db.notification.findFirst({ where: { id, userId: actor.id }, select: { href: true, readAt: true } });
  if (!row) return null;
  if (!row.readAt) await db.notification.updateMany({ where: { id, userId: actor.id, readAt: null }, data: { readAt: new Date() } });
  return safeRedirect(row.href, "/notifications");
}

export async function markAllNotificationsRead(actor: Actor) {
  await db.notification.updateMany({ where: { userId: actor.id, readAt: null }, data: { readAt: new Date() } });
}

export async function getNotificationPreferences(actor: Actor) {
  const rows = await db.notificationPreference.findMany({ where: { userId: actor.id } });
  return rows;
}

export async function updateNotificationPreferences(actor: Actor, prefs: { type: NotificationType; inApp: boolean; email: boolean }[]) {
  await db.$transaction(
    prefs.map((p) =>
      db.notificationPreference.upsert({
        where: { userId_type: { userId: actor.id, type: p.type } },
        create: { userId: actor.id, type: p.type, inApp: p.inApp, email: p.email },
        update: { inApp: p.inApp, email: p.email },
      }),
    ),
  );
}
