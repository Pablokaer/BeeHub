import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getViewer } from "@/server/auth/viewer";
import { getPublicProfile } from "@/server/profiles";
import { listConnections, listFollowers, listFollowing } from "@/server/social/graph";
import { PersonCard } from "@/components/entity-cards";
import { EmptyState, PageHeader, Tabs } from "@/components/ui/misc";
import { EntityLogo } from "@/components/ui/avatar";
import type { Viewer } from "@/server/auth/types";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";

type T = Messages["profiles"]["connections"];

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.profiles.connections.connections };
}

export default async function ProfileConnectionsPage({ params, searchParams }: PageProps<"/u/[username]/connections">) {
  const [{ username }, sp] = await Promise.all([params, searchParams]);
  const viewer = await getViewer();
  const [p, { t: messages }] = await Promise.all([getPublicProfile(viewer, decodeURIComponent(username)), getI18n()]);
  if (!p || p.restricted) notFound();
  const t = messages.profiles.connections;
  const tab = sp.tab === "followers" ? "followers" : sp.tab === "following" ? "following" : "connections";
  const after = typeof sp.after === "string" ? sp.after : undefined;
  const base = `/u/${p.username}/connections`;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader eyebrow={<Link href={`/u/${p.username}`} className="link-subtle">{p.displayName}</Link>} title={t.title} />
      <Tabs
        label={t.title}
        items={[
          { href: base, label: t.connections, active: tab === "connections" },
          { href: `${base}?tab=followers`, label: t.followers, active: tab === "followers", count: p.followerCount ?? undefined },
          { href: `${base}?tab=following`, label: t.following, active: tab === "following", count: p.followingCount ?? undefined },
        ]}
      />
      {tab === "connections" && <ConnectionsList viewer={viewer} userId={p.id} after={after} base={base} displayName={p.displayName} t={t} />}
      {tab === "followers" && <Followers viewer={viewer} userId={p.id} displayName={p.displayName} t={t} />}
      {tab === "following" && <Following viewer={viewer} userId={p.id} displayName={p.displayName} t={t} />}
    </div>
  );
}

function NetworkPrivate({ displayName, t }: { displayName: string; t: T }) {
  return <EmptyState title={t.privateTitle}>{fill(t.privateBody, { name: displayName })}</EmptyState>;
}

async function ConnectionsList({ viewer, userId, after, base, displayName, t }: { viewer: Viewer | null; userId: string; after?: string | undefined; base: string; displayName: string; t: T }) {
  const page = await listConnections(viewer, userId, { after, take: 100 });
  if (!page) return <NetworkPrivate displayName={displayName} t={t} />;
  const { items, nextCursor } = page;
  if (items.length === 0) return <EmptyState title={after ? t.noMore : t.none} />;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {items.map((u) => (
          <PersonCard key={u.id} user={u} />
        ))}
      </div>
      {nextCursor && (
        <p className="mt-4 text-center">
          <Link href={`${base}?after=${encodeURIComponent(nextCursor)}`} className="link text-sm">
            {t.showMore}
          </Link>
        </p>
      )}
    </>
  );
}

async function Followers({ viewer, userId, displayName, t }: { viewer: Viewer | null; userId: string; displayName: string; t: T }) {
  const users = await listFollowers(viewer, userId, { take: 100 });
  if (!users) return <NetworkPrivate displayName={displayName} t={t} />;
  if (users.length === 0) return <EmptyState title={t.noFollowers} />;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {users.map((u) => (
        <PersonCard key={u.id} user={u} />
      ))}
    </div>
  );
}

async function Following({ viewer, userId, displayName, t }: { viewer: Viewer | null; userId: string; displayName: string; t: T }) {
  const rows = await listFollowing(viewer, userId, { take: 100 });
  if (!rows) return <NetworkPrivate displayName={displayName} t={t} />;
  const visible = rows.filter((r) => r.user || (r.organization?.status === "ACTIVE") || (r.project?.status === "ACTIVE" && r.project.visibility === "PUBLIC"));
  if (visible.length === 0) return <EmptyState title={t.noFollowing} />;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {visible.map((r, i) =>
        r.user ? (
          <PersonCard key={i} user={r.user} />
        ) : r.organization ? (
          <Link key={i} href={`/o/${r.organization.slug}`} className="panel flex items-center gap-3 p-4 hover:border-line-strong">
            <EntityLogo name={r.organization.name} imageKey={r.organization.logoKey} kind="org" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{r.organization.name}</span>
              <span className="block truncate text-xs text-muted">{fill(t.organization, { about: r.organization.tagline ?? "" })}</span>
            </span>
          </Link>
        ) : r.project ? (
          <Link key={i} href={`/p/${r.project.slug}`} className="panel flex items-center gap-3 p-4 hover:border-line-strong">
            <EntityLogo name={r.project.name} imageKey={r.project.logoKey} kind="project" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{r.project.name}</span>
              <span className="block truncate text-xs text-muted">{fill(t.project, { about: r.project.summary })}</span>
            </span>
          </Link>
        ) : null,
      )}
    </div>
  );
}
