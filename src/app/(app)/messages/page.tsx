import type { Metadata } from "next";
import { Suspense } from "react";
import { requireViewerPage } from "@/server/auth/viewer";
import { ListSkeleton, PageHeader } from "@/components/ui/misc";
import { ConversationList } from "./conversation-list";
import { getI18n } from "@/server/i18n";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.profiles.messages.title };
}

export default async function MessagesPage() {
  const viewer = await requireViewerPage("/messages");
  const t = (await getI18n()).t.profiles.messages;
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title={t.title} />
      <div className="panel grid min-h-[60vh] overflow-hidden md:grid-cols-[320px_1fr]">
        <div className="border-line md:border-r">
          <Suspense fallback={<ListSkeleton rows={3} />}>
            <ConversationList viewer={viewer} />
          </Suspense>
        </div>
        <div className="hidden items-center justify-center p-8 text-sm text-muted md:flex">{t.select}</div>
      </div>
    </div>
  );
}
