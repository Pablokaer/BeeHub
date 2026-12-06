import type { Metadata } from "next";
import { Suspense } from "react";
import { Newspaper } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { feedReasonText, getFeed, type FeedMode } from "@/server/feed";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { listPublishIdentities } from "@/server/authz";
import { Comb, StreamTitle } from "@/components/colmeia/blocks";
import { GrowingProjects, SponsoredProjects } from "@/components/project-highlights";
import { Composer } from "@/components/composer";
import { PostCard } from "@/components/post-card";
import { PeopleYouMayKnow, ProfileSummary, RecommendedOpportunities, TrendingTags } from "@/components/sidebar";
import { EmptyState, ListSkeleton, Skeleton, Tabs } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.feed.page.title };
}

export default async function FeedPage({ searchParams }: PageProps<"/feed">) {
  const sp = await searchParams;
  const viewer = await requireViewerPage("/feed");
  const mode: FeedMode = sp.mode === "latest" ? "latest" : "for-you";
  const cursor = typeof sp.cursor === "string" ? sp.cursor : undefined;
  const [identities, { t: messages }] = await Promise.all([listPublishIdentities(viewer.id), getI18n()]);
  const t = messages.feed.page;
  const options = [
    { value: "user", label: viewer.displayName },
    ...identities.projects.map((p) => ({ value: `project:${p.id}`, label: p.name })),
    ...identities.orgs.map((o) => ({ value: `org:${o.id}`, label: o.name })),
  ];

  return (
    <div className="cm-columns">
      <div className="flex min-w-0 flex-col gap-2.5">
        <StreamTitle title={t.heading} />
        {viewer.emailVerified ? (
          <Composer
            viewerUsername={viewer.username}
            viewerAvatar={viewer.avatarKey}
            viewerArt={viewer.avatarArt}
            identities={options}
            placeholder={fill(t.composerPlaceholder, { name: viewer.displayName.split(" ")[0] ?? "" })}
          />
        ) : (
          <div className="panel p-4 text-sm text-muted">{t.confirmEmail}</div>
        )}
        <Tabs
          label={t.modeLabel}
          items={[
            { href: "/feed", label: t.forYou, active: mode === "for-you" },
            { href: "/feed?mode=latest", label: t.latest, active: mode === "latest" },
          ]}
        />
        <Suspense key={`${mode}-${cursor ?? ""}`} fallback={<ListSkeleton rows={3} />}>
          <FeedItems viewer={viewer} mode={mode} cursor={cursor} />
        </Suspense>
      </div>
      <aside aria-label={t.asideLabel} className="cm-aside">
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

async function FeedItems({ viewer, mode, cursor }: { viewer: Awaited<ReturnType<typeof requireViewerPage>>; mode: FeedMode; cursor?: string | undefined }) {
  const [feed, { t: messages }] = await Promise.all([getFeed(viewer, { mode, cursor }), getI18n()]);
  const t = messages.feed.page;
  if (feed.items.length === 0) {
    return (
      <EmptyState
        icon={<Newspaper />}
        title={mode === "latest" ? t.emptyLatest : t.emptyForYou}
        action={
          <div className="flex gap-2">
            <ButtonLink href="/discover?type=people" variant="secondary" size="sm">
              {t.findPeople}
            </ButtonLink>
            <ButtonLink href="/discover?type=projects" size="sm">
              {t.followProjects}
            </ButtonLink>
          </div>
        }
      >
        {t.emptyBody}
      </EmptyState>
    );
  }
  // Both modes continue from a cursor, so the way back is to the first page.
  const first = mode === "latest" ? "/feed?mode=latest" : "/feed";
  const next = feed.nextCursor ? `${first}${mode === "latest" ? "&" : "?"}cursor=${feed.nextCursor}` : null;
  return (
    <div className="flex flex-col gap-2.5">
      {feed.items.map(({ post, reason }) => (
        <PostCard key={post.id} post={post} signedIn reason={feedReasonText(reason, messages.feed)} />
      ))}
      <nav aria-label={t.pagesLabel} className="flex justify-between gap-2">
        {cursor ? (
          <ButtonLink href={first} variant="secondary" size="sm">
            {t.firstPage}
          </ButtonLink>
        ) : (
          <span />
        )}
        {next && (
          <ButtonLink href={next} variant="secondary" size="sm" rel="next">
            {mode === "latest" ? t.older : t.more} <span aria-hidden="true">→</span>
          </ButtonLink>
        )}
      </nav>
    </div>
  );
}
