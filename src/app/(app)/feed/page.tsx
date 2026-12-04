import type { Metadata } from "next";
import { Suspense } from "react";
import { Newspaper } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { getFeed, type FeedMode } from "@/server/feed";
import { listPublishIdentities } from "@/server/authz";
import { Comb, StreamTitle } from "@/components/colmeia/blocks";
import { GrowingProjects, SponsoredProjects } from "@/components/project-highlights";
import { Composer } from "@/components/composer";
import { PostCard } from "@/components/post-card";
import { PeopleYouMayKnow, ProfileSummary, RecommendedOpportunities, TrendingTags } from "@/components/sidebar";
import { EmptyState, ListSkeleton, Skeleton, Tabs } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";

export const metadata: Metadata = { title: "Home" };

export default async function FeedPage({ searchParams }: PageProps<"/feed">) {
  const sp = await searchParams;
  const viewer = await requireViewerPage("/feed");
  const mode: FeedMode = sp.mode === "latest" ? "latest" : "for-you";
  const page = Math.max(1, Number(sp.page) || 1);
  const cursor = mode === "for-you" && typeof sp.cursor === "string" ? sp.cursor : undefined;
  const identities = await listPublishIdentities(viewer.id);
  const options = [
    { value: "user", label: viewer.displayName },
    ...identities.projects.map((p) => ({ value: `project:${p.id}`, label: p.name })),
    ...identities.orgs.map((o) => ({ value: `org:${o.id}`, label: o.name })),
  ];

  return (
    <div className="cm-columns">
      <div className="flex min-w-0 flex-col gap-2.5">
        <StreamTitle title="Hive feed" />
        {viewer.emailVerified ? (
          <Composer
            viewerUsername={viewer.username}
            viewerAvatar={viewer.avatarKey}
            viewerArt={viewer.avatarArt}
            identities={options}
            placeholder={`What are you building, ${viewer.displayName.split(" ")[0]}?`}
          />
        ) : (
          <div className="panel p-4 text-sm text-muted">Confirm your email to start posting. Check the banner above.</div>
        )}
        <Tabs
          label="Feed mode"
          items={[
            { href: "/feed", label: "For you", active: mode === "for-you" },
            { href: "/feed?mode=latest", label: "Latest from your network", active: mode === "latest" },
          ]}
        />
        <Suspense key={`${mode}-${page}-${cursor ?? ""}`} fallback={<ListSkeleton rows={3} />}>
          <FeedItems viewer={viewer} mode={mode} page={page} cursor={cursor} />
        </Suspense>
      </div>
      <aside aria-label="Your profile, opportunities and people" className="cm-aside">
        <Suspense fallback={<Skeleton className="h-72 w-full" />}>
          <ProfileSummary viewer={viewer} />
        </Suspense>
        <Suspense fallback={<Skeleton className="h-48 w-full" />}>
          <RecommendedOpportunities viewer={viewer} />
        </Suspense>
        <Suspense fallback={<Skeleton className="h-40 w-full" />}>
          <PeopleYouMayKnow viewer={viewer} />
        </Suspense>
        <Suspense fallback={null}>
          <SponsoredProjects />
        </Suspense>
        <Suspense fallback={null}>
          <GrowingProjects />
        </Suspense>
        <Suspense fallback={null}>
          <TrendingTags />
        </Suspense>
        <Comb className="cm-comb-corner hidden lg:block" />
      </aside>
    </div>
  );
}

async function FeedItems({ viewer, mode, page, cursor }: { viewer: Awaited<ReturnType<typeof requireViewerPage>>; mode: FeedMode; page: number; cursor?: string }) {
  const feed = await getFeed(viewer, { mode, page, cursor });
  if (feed.items.length === 0) {
    return (
      <EmptyState
        icon={<Newspaper />}
        title={mode === "latest" ? "Nothing from your network yet" : "Your feed is quiet"}
        action={
          <div className="flex gap-2">
            <ButtonLink href="/discover?type=people" variant="secondary" size="sm">
              Find people
            </ButtonLink>
            <ButtonLink href="/discover?type=projects" size="sm">
              Follow projects
            </ButtonLink>
          </div>
        }
      >
        Connect with people and follow projects and organizations to see their updates here.
      </EmptyState>
    );
  }
  // For you continues from a cursor (its ranking is pinned to the first page); Latest pages by number.
  const prev = mode === "latest" ? (page > 1 ? `/feed?mode=latest&page=${page - 1}` : null) : cursor ? "/feed" : null;
  const next = mode === "latest" ? (feed.hasMore ? `/feed?mode=latest&page=${page + 1}` : null) : feed.nextCursor ? `/feed?cursor=${feed.nextCursor}` : null;
  return (
    <div className="flex flex-col gap-2.5">
      {feed.items.map(({ post, reason }) => (
        <PostCard key={post.id} post={post} signedIn reason={reason} />
      ))}
      <nav aria-label="Feed pages" className="flex justify-between gap-2">
        {prev ? (
          mode === "latest" ? (
            <ButtonLink href={prev} variant="secondary" size="sm" rel="prev">
              <span aria-hidden="true">←</span> Newer
            </ButtonLink>
          ) : (
            <ButtonLink href={prev} variant="secondary" size="sm">
              First page
            </ButtonLink>
          )
        ) : (
          <span />
        )}
        {next && (
          <ButtonLink href={next} variant="secondary" size="sm" rel="next">
            {mode === "latest" ? "Older" : "More"} <span aria-hidden="true">→</span>
          </ButtonLink>
        )}
      </nav>
    </div>
  );
}
