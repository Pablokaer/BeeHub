import type { Metadata } from "next";
import { Inbox } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { listConnectionRequests, listFollowRequests } from "@/server/social/graph";
import { listMyInvitations } from "@/server/invitations";
import { cancelConnectionAction, respondConnectionAction, respondFollowAction } from "@/app/actions/social";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";
import { PersonCard } from "@/components/entity-cards";
import { ActionButton } from "@/components/ui/action-button";
import { EmptyState, PageHeader, SectionTitle } from "@/components/ui/misc";
import { NetworkTabs } from "../tabs";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.profiles.network.requests.title };
}

export default async function RequestsPage() {
  const viewer = await requireViewerPage("/network/requests");
  const [{ incoming, outgoing }, follows, invitations, { t: messages, fmt }] = await Promise.all([listConnectionRequests(viewer), listFollowRequests(viewer), listMyInvitations(viewer), getI18n()]);
  const n = messages.profiles.network;
  const t = n.requests;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={n.title} />
      <NetworkTabs active="requests" counts={{ requests: incoming.length + follows.length, invitations: invitations.length }} />
      <section className="mb-6">
        <SectionTitle>{t.connectionRequests}</SectionTitle>
        {incoming.length === 0 ? (
          <EmptyState icon={<Inbox />} title={t.noPending} />
        ) : (
          <div className="flex flex-col gap-3">
            {incoming.map((r) => (
              <PersonCard
                key={r.user.id}
                user={r.user}
                note={
                  <>
                    {r.message && <span className="prose-plain block text-ink-2">“{r.message}”</span>}
                    {fmt.timeAgo(r.createdAt)}
                  </>
                }
                actions={
                  <>
                    <ActionButton action={respondConnectionAction} fields={{ userId: r.user.id, accept: "true" }} variant="primary">
                      {t.accept}
                    </ActionButton>
                    <ActionButton action={respondConnectionAction} fields={{ userId: r.user.id, accept: "false" }}>
                      {t.decline}
                    </ActionButton>
                  </>
                }
              />
            ))}
          </div>
        )}
      </section>
      {follows.length > 0 && (
        <section className="mb-6">
          <SectionTitle>{t.followRequests}</SectionTitle>
          <div className="flex flex-col gap-3">
            {follows.map((f) => (
              <PersonCard
                key={f.follower.id}
                user={f.follower}
                note={fmt.timeAgo(f.createdAt)}
                actions={
                  <>
                    <ActionButton action={respondFollowAction} fields={{ userId: f.follower.id, accept: "true" }} variant="primary">
                      {t.approve}
                    </ActionButton>
                    <ActionButton action={respondFollowAction} fields={{ userId: f.follower.id, accept: "false" }}>
                      {t.decline}
                    </ActionButton>
                  </>
                }
              />
            ))}
          </div>
        </section>
      )}
      <section>
        <SectionTitle>{t.sent}</SectionTitle>
        {outgoing.length === 0 ? (
          <p className="text-sm text-muted">{t.noneSent}</p>
        ) : (
          <div className="flex flex-col gap-3">
            {outgoing.map((r) => (
              <PersonCard
                key={r.user.id}
                user={r.user}
                note={fill(t.sentAgo, { ago: fmt.timeAgo(r.createdAt) })}
                actions={
                  <ActionButton action={cancelConnectionAction} fields={{ userId: r.user.id }} variant="ghost">
                    {t.withdraw}
                  </ActionButton>
                }
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
