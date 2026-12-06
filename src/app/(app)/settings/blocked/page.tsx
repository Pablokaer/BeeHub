import type { Metadata } from "next";
import { requireViewerPage } from "@/server/auth/viewer";
import { listBlocked } from "@/server/social/graph";
import { getI18n } from "@/server/i18n";
import { unblockAction } from "@/app/actions/settings";
import { PersonCard } from "@/components/entity-cards";
import { ActionButton } from "@/components/ui/action-button";
import { EmptyState } from "@/components/ui/misc";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.settings.blocked.title };
}

export default async function BlockedPage() {
  const viewer = await requireViewerPage("/settings/blocked");
  const [rows, { t }] = await Promise.all([listBlocked(viewer), getI18n()]);
  const s = t.settings.blocked;
  if (rows.length === 0) return <EmptyState title={s.emptyTitle}>{s.emptyBody}</EmptyState>;
  return (
    <div className="flex flex-col gap-3">
      {rows.map((r) => (
        <PersonCard
          key={r.blocked.id}
          user={r.blocked}
          actions={
            <ActionButton action={unblockAction} fields={{ userId: r.blocked.id }}>
              {s.unblock}
            </ActionButton>
          }
        />
      ))}
    </div>
  );
}
