import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { getViewer, requireViewerPage } from "@/server/auth/viewer";
import type { Viewer } from "@/server/auth/types";
import { getConversation } from "@/server/messaging";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { memberName } from "../member-name";
import { isAppError } from "@/server/errors";
import { Avatar } from "@/components/ui/avatar";
import { ListSkeleton } from "@/components/ui/misc";
import { ConversationList } from "../conversation-list";
import { Thread } from "./thread";
import { ConversationMenu } from "./conversation-menu";

// Shared by generateMetadata and the page, so the conversation loads (and is marked read) once per request.
const loadConversation = cache((viewer: Viewer, id: string) =>
  getConversation(viewer, id).catch((e) => {
    if (isAppError(e) && e.code === "NOT_FOUND") return null;
    throw e;
  }),
);

export async function generateMetadata({ params }: PageProps<"/messages/[id]">): Promise<Metadata> {
  const { id } = await params;
  const viewer = await getViewer();
  const [conv, { t }] = await Promise.all([viewer ? loadConversation(viewer, id) : null, getI18n()]);
  const m = t.profiles.messages;
  return { title: conv ? fill(m.conversationWith, { name: memberName(conv.other, m) }) : m.conversation };
}

export default async function ConversationPage({ params }: PageProps<"/messages/[id]">) {
  const { id } = await params;
  const viewer = await requireViewerPage(`/messages/${id}`);
  const [conv, { t: messages, locale }] = await Promise.all([loadConversation(viewer, id), getI18n()]);
  if (!conv) notFound();
  const t = messages.profiles.messages;
  const other = conv.other;
  const name = memberName(other, t);
  const deleted = !other || other.status === "DELETED";
  const closedNotice = deleted ? t.deletedNotice : conv.blockedByViewer ? fill(t.blockedNotice, { name }) : undefined;
  const title = fill(t.conversationWith, { name });
  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="sr-only">{title}</h1>
      <div className="panel grid h-[calc(100dvh-170px)] min-h-[420px] overflow-hidden md:grid-cols-[320px_1fr]">
        <div className="hidden overflow-y-auto border-r border-line md:block">
          <Suspense fallback={<ListSkeleton rows={3} />}>
            <ConversationList viewer={viewer} activeId={id} />
          </Suspense>
        </div>
        <section className="flex min-h-0 flex-col" aria-label={title}>
          <header className="flex items-center gap-3 border-b border-line px-4 py-3">
            <Link href="/messages" className="md:hidden" aria-label={t.back}>
              <ArrowLeft className="size-5" />
            </Link>
            <Avatar seed={other?.username ?? "unavailable"} imageKey={other?.profile?.avatarKey} art={other?.profile?.avatarArt} size="sm" />
            <div className="min-w-0">
              {other?.status === "ACTIVE" ? (
                <Link href={`/u/${other.username}`} className="block truncate text-sm font-semibold hover:underline">
                  {name}
                </Link>
              ) : (
                <span className="text-sm font-semibold">{name}</span>
              )}
              {other?.profile?.headline && <p className="truncate text-xs text-muted">{other.profile.headline}</p>}
            </div>
            {other && !deleted && (
              <ConversationMenu conversationId={conv.id} otherId={other.id} name={name} canReport={other.status === "ACTIVE"} canBlock={conv.canBlock} t={t} />
            )}
          </header>
          <Thread
            conversationId={conv.id}
            viewerId={viewer.id}
            otherName={name}
            canSend={conv.canSend && viewer.emailVerified}
            closedNotice={closedNotice}
            otherLastReadAt={conv.otherLastReadAt?.toISOString() ?? null}
            initial={conv.messages.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() }))}
            t={t}
            locale={locale}
          />
        </section>
      </div>
    </div>
  );
}
