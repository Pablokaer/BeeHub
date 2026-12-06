import type { Metadata } from "next";
import { Bell } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { listNotifications } from "@/server/notifications";
import { getI18n } from "@/server/i18n";
import { markAllNotificationsReadAction, markNotificationReadAction } from "@/app/actions/social";
import { ActionButton } from "@/components/ui/action-button";
import { Avatar } from "@/components/ui/avatar";
import { EmptyState, PageHeader, Tabs } from "@/components/ui/misc";
import { NotificationLink } from "./notification-link";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.feed.notifications.title };
}

export default async function NotificationsPage({ searchParams }: PageProps<"/notifications">) {
  const sp = await searchParams;
  const viewer = await requireViewerPage("/notifications");
  const unreadOnly = sp.filter === "unread";
  const [{ items }, { t: messages, fmt }] = await Promise.all([listNotifications(viewer, { take: 60, unreadOnly }), getI18n()]);
  const t = messages.feed.notifications;
  const hasUnread = items.some((n) => !n.readAt);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={t.title}
        actions={
          hasUnread && (
            <ActionButton action={markAllNotificationsReadAction} size="sm">
              {t.markAll}
            </ActionButton>
          )
        }
      />
      <Tabs label={t.filterLabel} items={[{ href: "/notifications", label: t.all, active: !unreadOnly }, { href: "/notifications?filter=unread", label: t.unread, active: unreadOnly }]} />
      {items.length === 0 ? (
        <EmptyState icon={<Bell />} title={unreadOnly ? t.caughtUp : t.none}>
          {t.emptyBody}
        </EmptyState>
      ) : (
        <ul className="panel divide-y divide-line overflow-hidden">
          {items.map((n) => {
            return (
              <li key={n.id} className={n.readAt ? "" : "bg-accent-soft/40"}>
                <NotificationLink action={markNotificationReadAction} id={n.id} unread={!n.readAt} unreadLabel={t.unreadPrefix}>
                  <Avatar seed={n.actor?.username ?? "beehub"} imageKey={n.actor?.profile?.avatarKey} art={n.actor?.profile?.avatarArt} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-ink">{n.text}</span>
                    <span className="text-xs text-muted">{fmt.timeAgo(n.createdAt)}</span>
                  </span>
                  {/* Visual dot only: the button announces "Unread:" itself. */}
                  {!n.readAt && <span className="mt-2 size-2 shrink-0 rounded-full bg-signal" aria-hidden />}
                </NotificationLink>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
