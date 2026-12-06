import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, LockKeyhole } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { personalAnalytics } from "@/server/analytics";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { EmptyState, PageHeader } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.profiles.analytics.title, robots: { index: false, follow: false } };
}

export default async function AnalyticsPage() {
  const viewer = await requireViewerPage("/analytics");
  const [data, { t: messages, fmt }] = await Promise.all([personalAnalytics(viewer), getI18n()]);
  const t = messages.profiles.analytics;
  return <div>
    <Link href="/feed" className="mb-6 inline-flex items-center gap-2 text-sm text-accent"><ArrowLeft className="size-4" aria-hidden />{t.back}</Link>
    <PageHeader title={t.title} description={t.description} actions={<span className="inline-flex items-center gap-2 text-xs text-muted"><LockKeyhole className="size-4" aria-hidden />{t.onlyYou}</span>} />
    <p className="mb-6 text-sm text-muted">{fill(t.period, { from: fmt.date(data.since), to: fmt.date(data.until) })}</p>
    <dl className="grid grid-cols-2 gap-x-8 gap-y-6 border-y border-line py-6 lg:grid-cols-4">
      {[
        {label: t.followers, value: data.followers, detail: t.followersDetail},
        {label: t.connections, value: data.connections, detail: t.connectionsDetail},
        {label: t.posts, value: data.posts, detail: t.postsDetail},
        {label: t.interactions, value: data.interactions, detail: t.interactionsDetail},
      ].map(m => <div key={m.label}><dt className="text-sm text-ink-2">{m.label}</dt><dd className="mt-2 text-3xl font-semibold tabular-nums text-accent">{fmt.number(m.value)}</dd><p className="mt-2 text-xs text-muted">{m.detail}</p></div>)}
    </dl>
    <section className="py-8" aria-labelledby="engagement-heading">
      <h2 id="engagement-heading" className="mb-4 text-lg font-semibold">{t.interactionsTitle}</h2>
      <dl className="flex flex-wrap gap-x-12 gap-y-4 text-sm">{[{label:t.likes,value:data.likes},{label:t.comments,value:data.comments},{label:t.reposts,value:data.shares}].map(m=><div key={m.label} className="flex gap-3"><dt className="text-muted">{m.label}</dt><dd className="font-semibold tabular-nums">{fmt.number(m.value)}</dd></div>)}</dl>
      <p className="mt-4 max-w-3xl text-xs leading-relaxed text-muted">{t.note}</p>
    </section>
    <section className="border-t border-line py-6" aria-labelledby="recent-posts-heading">
      <h2 id="recent-posts-heading" className="mb-5 text-lg font-semibold">{t.recentTitle}</h2>
      {data.recentPosts.length ? <ul className="divide-y divide-line">{data.recentPosts.map(post=><li key={post.id} className="flex flex-wrap items-start justify-between gap-3 py-4"><div className="min-w-0 flex-1"><Link href={`/posts/${post.id}`} className="line-clamp-2 text-sm font-medium hover:text-accent hover:underline">{post.body.trim() || t.sharedPost}</Link><time className="mt-2 block text-xs text-muted" dateTime={post.createdAt.toISOString()}>{fmt.date(post.createdAt)}</time></div><p className="text-xs text-ink-2">{fill(t.postCounts, { likes: fmt.number(post._count.reactions), comments: fmt.number(post._count.comments), reposts: fmt.number(post._count.reposts) })}</p></li>)}</ul> : <EmptyState title={t.emptyTitle} action={<ButtonLink href="/feed" size="sm">{t.share}</ButtonLink>}>{t.emptyBody}</EmptyState>}
    </section>
  </div>;
}
