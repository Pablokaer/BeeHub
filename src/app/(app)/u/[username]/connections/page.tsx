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

export const metadata: Metadata = { title: "Connections" };

export default async function ProfileConnectionsPage({ params, searchParams }: PageProps<"/u/[username]/connections">) {
  const [{ username }, sp] = await Promise.all([params, searchParams]);
  const viewer = await getViewer();
  const p = await getPublicProfile(viewer, decodeURIComponent(username));
  if (!p || p.restricted) notFound();
  const tab = sp.tab === "followers" ? "followers" : sp.tab === "following" ? "following" : "connections";
  const after = typeof sp.after === "string" ? sp.after : undefined;
  const base = `/u/${p.username}/connections`;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader eyebrow={<Link href={`/u/${p.username}`} className="link-subtle">{p.displayName}</Link>} title="Network" />
      <Tabs
        label="Network"
        items={[
          { href: base, label: "Connections", active: tab === "connections" },
          { href: `${base}?tab=followers`, label: "Followers", active: tab === "followers", count: p.followerCount ?? undefined },
          { href: `${base}?tab=following`, label: "Following", active: tab === "following", count: p.followingCount ?? undefined },
        ]}
      />
      {tab === "connections" && <ConnectionsList viewer={viewer} userId={p.id} after={after} base={base} displayName={p.displayName} />}
      {tab === "followers" && <Followers viewer={viewer} userId={p.id} displayName={p.displayName} />}
      {tab === "following" && <Following viewer={viewer} userId={p.id} displayName={p.displayName} />}
    </div>
  );
}

function NetworkPrivate({ displayName }: { displayName: string }) {
  return <EmptyState title="Network is private">{displayName} only shares their network with selected people.</EmptyState>;
}

async function ConnectionsList({ viewer, userId, after, base, displayName }: { viewer: Viewer | null; userId: string; after?: string | undefined; base: string; displayName: string }) {
  const page = await listConnections(viewer, userId, { after, take: 100 });
  if (!page) return <NetworkPrivate displayName={displayName} />;
  const { items, nextCursor } = page;
  if (items.length === 0) return <EmptyState title={after ? "No more connections" : "No connections yet"} />;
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
            Show more connections
          </Link>
        </p>
      )}
    </>
  );
}

async function Followers({ viewer, userId, displayName }: { viewer: Viewer | null; userId: string; displayName: string }) {
  const users = await listFollowers(viewer, userId, { take: 100 });
  if (!users) return <NetworkPrivate displayName={displayName} />;
  if (users.length === 0) return <EmptyState title="No followers yet" />;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {users.map((u) => (
        <PersonCard key={u.id} user={u} />
      ))}
    </div>
  );
}

async function Following({ viewer, userId, displayName }: { viewer: Viewer | null; userId: string; displayName: string }) {
  const rows = await listFollowing(viewer, userId, { take: 100 });
  if (!rows) return <NetworkPrivate displayName={displayName} />;
  const visible = rows.filter((r) => r.user || (r.organization?.status === "ACTIVE") || (r.project?.status === "ACTIVE" && r.project.visibility === "PUBLIC"));
  if (visible.length === 0) return <EmptyState title="Not following anyone yet" />;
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
              <span className="block truncate text-xs text-muted">Organization · {r.organization.tagline}</span>
            </span>
          </Link>
        ) : r.project ? (
          <Link key={i} href={`/p/${r.project.slug}`} className="panel flex items-center gap-3 p-4 hover:border-line-strong">
            <EntityLogo name={r.project.name} imageKey={r.project.logoKey} kind="project" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-semibold">{r.project.name}</span>
              <span className="block truncate text-xs text-muted">Project · {r.project.summary}</span>
            </span>
          </Link>
        ) : null,
      )}
    </div>
  );
}
