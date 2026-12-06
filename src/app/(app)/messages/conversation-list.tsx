import Link from "next/link";
import { MessageSquare } from "lucide-react";
import type { Viewer } from "@/server/auth/types";
import { listConversations } from "@/server/messaging";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { memberName } from "./member-name";
import { truncate } from "@/lib/text";
import { Avatar } from "@/components/ui/avatar";
import { EmptyState } from "@/components/ui/misc";
import { cn } from "@/components/ui/cn";

export async function ConversationList({ viewer, activeId }: { viewer: Viewer; activeId?: string }) {
  const [items, { t: messages, fmt }] = await Promise.all([listConversations(viewer), getI18n()]);
  const t = messages.profiles.messages;
  if (items.length === 0) {
    return (
      <EmptyState icon={<MessageSquare />} title={t.emptyTitle} className="m-3 border-0">
        {t.emptyBody}
      </EmptyState>
    );
  }
  return (
    <ul className="divide-y divide-line" aria-label={t.listLabel}>
      {items.map((c) => {
        const name = memberName(c.other, t);
        return (
          <li key={c.id}>
            <Link
              href={`/messages/${c.id}`}
              aria-current={c.id === activeId ? "page" : undefined}
              className={cn("flex gap-3 px-4 py-3 hover:bg-sunken", c.id === activeId && "bg-sunken")}
            >
              <Avatar seed={c.other?.username ?? "unavailable"} imageKey={c.other?.profile?.avatarKey} art={c.other?.profile?.avatarArt} size="md" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className={cn("truncate text-sm", c.unread ? "font-semibold" : "font-medium")}>{name}</span>
                  {c.last && <span className="shrink-0 text-[11px] text-muted">{fmt.timeAgo(c.last.createdAt)}</span>}
                </span>
                <span className={cn("block truncate text-[13px]", c.unread ? "text-ink" : "text-muted")}>
                  {c.last ? (c.last.senderId === viewer.id ? fill(t.you, { text: truncate(c.last.body, 80) }) : truncate(c.last.body, 80)) : t.noMessages}
                </span>
              </span>
              {c.unread && (
                <>
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-signal" aria-hidden="true" />
                  <span className="sr-only">{t.unread}</span>
                </>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
