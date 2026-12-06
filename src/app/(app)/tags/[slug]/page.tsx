import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getViewer } from "@/server/auth/viewer";
import { getTagBySlug } from "@/server/tags";
import { listPostsFor } from "@/server/posts";
import { searchOpportunities, searchPeople, searchProjects } from "@/server/search";
import { PageHeader, Panel, SectionTitle, EmptyState } from "@/components/ui/misc";
import { PostList } from "@/components/post-card";
import { OpportunityRow } from "@/components/opportunity-card";
import { PersonCard, ProjectCard } from "@/components/entity-cards";
import { entityMetadata, NOINDEX } from "@/lib/seo";
import { siteConfig } from "@/lib/constants";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";

export async function generateMetadata({ params }: PageProps<"/tags/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const [tag, { t }] = await Promise.all([getTagBySlug(decodeURIComponent(slug)), getI18n()]);
  if (!tag) return { title: `#${slug}`, robots: NOINDEX };
  return entityMetadata({
    title: `#${tag.name}`,
    description: fill(t.feed.tags.metaDescription, { tag: tag.name, site: siteConfig.name }),
    path: `/tags/${encodeURIComponent(tag.slug)}`,
    // A tag nothing uses yet is an empty page.
    indexable: tag.usageCount > 0,
  });
}

/** Everything connected by one tag: people with the skill, projects using it, opportunities asking for it and posts. */
export default async function TagPage({ params }: PageProps<"/tags/[slug]">) {
  const { slug } = await params;
  const viewer = await getViewer();
  const tag = await getTagBySlug(decodeURIComponent(slug));
  if (!tag) notFound();
  const [posts, projects, people, opps, { t: messages, fmt }] = await Promise.all([
    listPostsFor(viewer, { tagSlug: tag.slug }, { take: 10 }),
    searchProjects(viewer, { tags: [tag.slug] }),
    searchPeople(viewer, { skills: [tag.slug] }),
    searchOpportunities(viewer, { tags: [tag.slug] }),
    getI18n(),
  ]);
  const t = messages.feed.tags;
  return (
    <div>
      <PageHeader eyebrow={t.eyebrow} title={tag.name} description={fmt.count(tag.usageCount, t.usage)} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-4">
          {projects.items.length > 0 && (
            <section>
              <SectionTitle action={<Link href={`/discover?type=projects&tech=${tag.slug}`} className="link text-[13px]">{t.seeAll}</Link>}>{t.projects}</SectionTitle>
              <div className="grid gap-3 md:grid-cols-2">
                {projects.items.slice(0, 4).map((p) => (
                  <ProjectCard key={p.id} project={p} />
                ))}
              </div>
            </section>
          )}
          <section>
            <SectionTitle>{t.posts}</SectionTitle>
            {posts.items.length === 0 ? <EmptyState title={fill(t.noPosts, { tag: tag.slug })} /> : <PostList posts={posts.items} signedIn={!!viewer} />}
          </section>
        </div>
        <aside aria-label={t.asideLabel} className="flex flex-col gap-4">
          <Panel className="p-0">
            <div className="px-4 pt-4">
              <SectionTitle action={<Link href={`/opportunities?skills=${tag.slug}`} className="link text-[13px]">{t.seeAll}</Link>}>{t.opportunities}</SectionTitle>
            </div>
            {opps.items.length === 0 ? (
              <p className="px-4 pb-4 text-sm text-muted">{t.noneOpen}</p>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {opps.items.slice(0, 5).map((o) => (
                  <li key={o.id}>
                    <OpportunityRow opportunity={o} />
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel>
            <SectionTitle action={<Link href={`/discover?type=people&skills=${tag.slug}`} className="link text-[13px]">{t.seeAll}</Link>}>{t.people}</SectionTitle>
            {people.items.length === 0 ? (
              <p className="text-sm text-muted">{t.noPeople}</p>
            ) : (
              people.items.slice(0, 5).map((u) => <PersonCard key={u.id} user={u} compact />)
            )}
          </Panel>
        </aside>
      </div>
    </div>
  );
}
