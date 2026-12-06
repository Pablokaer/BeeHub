import type { Metadata } from "next";
import Link from "next/link";
import { Users } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { connectionCount, listConnectionRequests, listConnections, listFollowRequests } from "@/server/social/graph";
import { suggestPeople } from "@/server/matching";
import { listMyInvitations } from "@/server/invitations";
import { connectAction, removeConnectionAction, startConversationAction } from "@/app/actions/social";
import { PersonCard } from "@/components/entity-cards";
import { ActionButton } from "@/components/ui/action-button";
import { EmptyState, PageHeader, Panel, SectionTitle } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";
import { NetworkTabs } from "./tabs";
import { getI18n } from "@/server/i18n";
import { fill, rich } from "@/lib/i18n/text";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.profiles.network.title };
}

export default async function NetworkPage({ searchParams }: PageProps<"/network">) {
  const [viewer, sp] = await Promise.all([requireViewerPage("/network"), searchParams]);
  const after = typeof sp.after === "string" ? sp.after : undefined;
  const [page, total, suggestions, requests, followRequests, invitations, { t: messages, fmt }] = await Promise.all([
    listConnections(viewer, viewer.id, { after, take: 100 }),
    connectionCount(viewer.id),
    suggestPeople(viewer.id, 8),
    listConnectionRequests(viewer),
    listFollowRequests(viewer),
    listMyInvitations(viewer),
    getI18n(),
  ]);
  const t = messages.profiles.network;
  // The owner can always see their own network, so the page is never null here.
  const connections = page ?? { items: [], nextCursor: null };
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t.title} description={t.description} />
      <NetworkTabs active="connections" counts={{ requests: requests.incoming.length + followRequests.length, invitations: invitations.length }} />
      {suggestions.length > 0 && (
        <Panel className="mb-4">
          <SectionTitle>{t.suggestions}</SectionTitle>
          <div className="grid gap-x-6 sm:grid-cols-2">
            {suggestions.map(({ user, mutual, shared }) => (
              <PersonCard
                key={user.id}
                user={user}
                compact
                note={mutual > 0 ? fmt.count(mutual, t.reasonMutual) : fmt.count(shared, t.reasonShared)}
                actions={
                  viewer.emailVerified && (
                    <ActionButton action={connectAction} fields={{ userId: user.id }}>
                      {t.connect}
                    </ActionButton>
                  )
                }
              />
            ))}
          </div>
        </Panel>
      )}
      <section aria-labelledby="conn-title">
        <h2 id="conn-title" className="mb-2.5 text-[15px] font-semibold">
          {fill(t.connectionsCount, { count: fmt.number(total) })}
        </h2>
        {connections.items.length === 0 ? (
          <EmptyState icon={<Users />} title={t.emptyTitle} action={<ButtonLink href="/discover?type=people" size="sm">{t.findPeople}</ButtonLink>}>
            {t.emptyBody}
          </EmptyState>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {connections.items.map((u) => (
              <PersonCard
                key={u.id}
                user={u}
                actions={
                  <>
                    <ActionButton action={startConversationAction} fields={{ userId: u.id }}>
                      {t.message}
                    </ActionButton>
                    <ActionButton action={removeConnectionAction} fields={{ userId: u.id }} variant="ghost" confirm={t.removeConfirm}>
                      {t.remove}
                    </ActionButton>
                  </>
                }
              />
            ))}
          </div>
        )}
        {connections.nextCursor && (
          <p className="mt-4 text-center">
            <Link href={`/network?after=${encodeURIComponent(connections.nextCursor)}`} className="link text-sm">
              {t.showMore}
            </Link>
          </p>
        )}
      </section>
      <p className="mt-6 text-[13px] text-muted">
        {rich(t.followingHint, {
          link: (
            <Link href={`/u/${viewer.username}/connections?tab=following`} className="link">
              {t.followingLink}
            </Link>
          ),
        })}
      </p>
    </div>
  );
}
