import type { Metadata } from "next";
import Link from "next/link";
import { Compass, Search } from "lucide-react";
import { getViewer } from "@/server/auth/viewer";
import { quickSearch, searchOrganizations, searchPeople, searchPosts, searchProjects, type Page } from "@/server/search";
import { resultCountText } from "@/lib/pagination";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";
import { popularTags } from "@/server/tags";
import type { Viewer } from "@/server/auth/types";
import {
  availabilityLabels, collaborationLabels, enumKeys, experienceLabels, orgSizeLabels, orgTypeLabels, projectCategoryLabels, projectStageLabels,
} from "@/lib/constants";
import { bool, cursor, enumList, list, str, type SP } from "@/lib/search-params";
import { OrgCard, PersonCard, ProjectCard } from "@/components/entity-cards";
import { OpportunityCard } from "@/components/opportunity-card";
import { PostList } from "@/components/post-card";
import { FilterCheck, FilterGroup, FilterPanel, FilterText } from "@/components/filters";
import { EmptyState, PageHeader, Pagination, SectionTitle, Tabs, TagChip } from "@/components/ui/misc";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.feed.discover.title };
}

const TYPES = ["all", "people", "projects", "organizations", "posts"] as const;
type DiscoverType = (typeof TYPES)[number];

export default async function DiscoverPage({ searchParams }: PageProps<"/discover">) {
  const sp = (await searchParams) as SP;
  const [viewer, { t: messages }] = await Promise.all([getViewer(), getI18n()]);
  const t = messages.feed.discover;
  const type: DiscoverType = TYPES.find((t) => t === str(sp, "type")) ?? "all";
  const q = str(sp, "q");
  const tabHref = (t: DiscoverType) => {
    const p = new URLSearchParams();
    if (t !== "all") p.set("type", t);
    if (q) p.set("q", q);
    const s = p.toString();
    return `/discover${s ? `?${s}` : ""}`;
  };

  return (
    <div>
      <PageHeader title={t.title} description={t.description} />
      <form action="/discover" role="search" className="mb-4 flex gap-2">
        {type !== "all" && <input type="hidden" name="type" value={type} />}
        {Object.entries(sp).flatMap(([key, value]) =>
          key === "q" || key === "type" || key === "page" || key === "cursor" ? [] :
            (Array.isArray(value) ? value : [value]).map((item, index) =>
              item ? <input key={`${key}-${index}`} type="hidden" name={key} value={item} /> : null,
            ),
        )}
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <label htmlFor="discover-q" className="sr-only">
            {t.searchLabel}
          </label>
          <input id="discover-q" name="q" type="search" defaultValue={q} placeholder={t.searchPlaceholder} className="h-10 w-full rounded-md border border-line-strong bg-surface pl-9 pr-3 text-sm focus:border-accent" />
        </div>
        <button type="submit" className="cm-gold h-11 px-5 text-sm">
          {t.searchButton}
        </button>
      </form>
      <Tabs
        label={t.tabsLabel}
        items={TYPES.map((k) => ({ href: tabHref(k), label: t.tabs[k], active: type === k }))}
      />
      {type === "all" && <Overview viewer={viewer} q={q} tabHref={tabHref} />}
      {type === "people" && <People viewer={viewer} sp={sp} />}
      {type === "projects" && <Projects viewer={viewer} sp={sp} />}
      {type === "organizations" && <Organizations sp={sp} />}
      {type === "posts" && <Posts viewer={viewer} sp={sp} />}
    </div>
  );
}

async function Overview({ viewer, q, tabHref }: { viewer: Viewer | null; q?: string | undefined; tabHref: (t: DiscoverType) => string }) {
  const t = (await getI18n()).t.feed.discover;
  if (!q) {
    const [projects, tags, orgs] = await Promise.all([searchProjects(viewer, { openOpportunities: true }), popularTags(24), searchOrganizations({})]);
    return (
      <div className="flex flex-col gap-8">
        {tags.length > 0 && (
          <section>
            <SectionTitle>{t.browseByTag}</SectionTitle>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <TagChip key={t.slug} slug={t.slug} name={t.name} />
              ))}
            </div>
          </section>
        )}
        <section>
          <SectionTitle action={<Link href="/discover?type=projects&open=1" className="link text-[13px]">{t.seeAll}</Link>}>{t.recruiting}</SectionTitle>
          {projects.items.length === 0 ? (
            <EmptyState icon={<Compass />} title={t.noneRecruiting} />
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {projects.items.slice(0, 6).map((p) => (
                <ProjectCard key={p.id} project={p} />
              ))}
            </div>
          )}
        </section>
        {orgs.items.length > 0 && (
          <section>
            <SectionTitle action={<Link href="/discover?type=organizations" className="link text-[13px]">{t.seeAll}</Link>}>{t.organizations}</SectionTitle>
            <div className="grid gap-4 md:grid-cols-2">
              {orgs.items.slice(0, 4).map((o) => (
                <OrgCard key={o.id} org={o} />
              ))}
            </div>
          </section>
        )}
      </div>
    );
  }
  const r = await quickSearch(viewer, q);
  if (r.people.length + r.projects.length + r.organizations.length + r.opportunities.length === 0) return <EmptyState icon={<Search />} title={fill(t.noResults, { q })}>{t.noResultsHint}</EmptyState>;
  return (
    <div className="flex flex-col gap-8">
      {r.opportunities.length > 0 && (
        <section>
          <SectionTitle action={r.more.opportunities ? <Link href={`/opportunities?q=${encodeURIComponent(q)}`} className="link text-[13px]">{t.allOpportunities}</Link> : undefined}>{t.opportunities}</SectionTitle>
          <div className="flex flex-col gap-3">
            {r.opportunities.map((o) => (
              <OpportunityCard key={o.id} opportunity={o} />
            ))}
          </div>
        </section>
      )}
      {r.projects.length > 0 && (
        <section>
          <SectionTitle action={r.more.projects ? <Link href={tabHref("projects")} className="link text-[13px]">{t.allProjects}</Link> : undefined}>{t.projects}</SectionTitle>
          <div className="grid gap-4 md:grid-cols-2">
            {r.projects.map((p) => (
              <ProjectCard key={p.id} project={p} />
            ))}
          </div>
        </section>
      )}
      {r.people.length > 0 && (
        <section>
          <SectionTitle action={r.more.people ? <Link href={tabHref("people")} className="link text-[13px]">{t.allPeople}</Link> : undefined}>{t.people}</SectionTitle>
          <div className="grid gap-4 md:grid-cols-2">
            {r.people.map((u) => (
              <PersonCard key={u.id} user={u} />
            ))}
          </div>
        </section>
      )}
      {r.organizations.length > 0 && (
        <section>
          <SectionTitle action={r.more.organizations ? <Link href={tabHref("organizations")} className="link text-[13px]">{t.allOrganizations}</Link> : undefined}>{t.organizations}</SectionTitle>
          <div className="grid gap-4 md:grid-cols-2">
            {r.organizations.map((o) => (
              <OrgCard key={o.id} org={o} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

async function Layout({ filters, children, results, sp, base }: { filters: React.ReactNode; children: React.ReactNode; results: Page<unknown>; sp: SP; base: string; }) {
  const { t, fmt } = await getI18n();
  const d = t.feed.discover;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside aria-label={d.filtersLabel}>{filters}</aside>
      <section aria-label={d.resultsLabel} className="min-w-0">
        <p className="mb-3 text-[13px] text-muted" aria-live="polite">
          {resultCountText(results, d.results, fmt)}
        </p>
        {children}
        <Pagination page={results.page} hasMore={results.hasMore} nextCursor={results.nextCursor} baseHref={base} params={sp} />
      </section>
    </div>
  );
}

async function People({ viewer, sp }: { viewer: Viewer | null; sp: SP }) {
  const f = {
    q: str(sp, "q"),
    skills: list(sp, "skills"),
    interests: list(sp, "interests"),
    location: str(sp, "location"),
    availability: enumList(sp, "availability", availabilityLabels).filter((a) => a !== "UNAVAILABLE"),
    experience: enumList(sp, "level", experienceLabels),
    language: str(sp, "language"),
    cursor: cursor(sp),
  };
  const [r, { t: messages }] = await Promise.all([searchPeople(viewer, f), getI18n()]);
  const t = messages.feed.discover;
  const l = t.filters;
  return (
    <Layout
      results={r}
      sp={sp}
      base="/discover"
      filters={
        <FilterPanel action="/discover" hidden={{ type: "people", q: f.q }}>
          <FilterText name="skills" label={l.skills} defaultValue={f.skills.join(", ")} placeholder="react, ui/ux" />
          <FilterText name="interests" label={l.interests} defaultValue={f.interests.join(", ")} placeholder="ai, education" />
          <FilterGroup legend={l.availability}>
            {enumKeys(availabilityLabels)
              .filter((a) => a !== "UNAVAILABLE")
              .map((v) => (
                <FilterCheck key={v} name="availability" value={v} label={messages.profiles.labels.availability[v]} checked={f.availability.includes(v)} />
              ))}
          </FilterGroup>
          <FilterGroup legend={l.experience}>
            {enumKeys(experienceLabels).map((v) => (
              <FilterCheck key={v} name="level" value={v} label={messages.profiles.labels.experience[v]} checked={f.experience.includes(v)} />
            ))}
          </FilterGroup>
          <FilterText name="location" label={l.location} defaultValue={f.location} />
          <FilterText name="language" label={l.language} defaultValue={f.language} placeholder={l.languagePlaceholder} />
        </FilterPanel>
      }
    >
      {r.items.length === 0 ? (
        <EmptyState title={t.noPeople} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {r.items.map((u) => (
            <PersonCard key={u.id} user={u} />
          ))}
        </div>
      )}
    </Layout>
  );
}

async function Projects({ viewer, sp }: { viewer: Viewer | null; sp: SP }) {
  const f = {
    q: str(sp, "q"),
    category: enumList(sp, "category", projectCategoryLabels),
    stage: enumList(sp, "stage", projectStageLabels),
    tech: list(sp, "tech"),
    lookingFor: list(sp, "lookingFor"),
    collaborationType: enumList(sp, "collab", collaborationLabels),
    openOpportunities: bool(sp, "open"),
    beginnerFriendly: bool(sp, "beginners"),
    openSource: bool(sp, "oss"),
    sort: (["recent", "new", "name"] as const).find((s) => s === str(sp, "sort")),
    cursor: cursor(sp),
  };
  const [r, { t: messages }] = await Promise.all([searchProjects(viewer, f), getI18n()]);
  const t = messages.feed.discover;
  const l = t.filters;
  return (
    <Layout
      results={r}
      sp={sp}
      base="/discover"
      filters={
        <FilterPanel action="/discover" hidden={{ type: "projects", q: f.q }}>
          <FilterText name="lookingFor" label={l.lookingFor} defaultValue={f.lookingFor.join(", ")} placeholder="frontend, marketing" />
          <FilterGroup legend={l.recruiting}>
            <FilterCheck name="open" value="1" label={l.hasOpenOpportunities} checked={!!f.openOpportunities} />
            <FilterCheck name="beginners" value="1" label={l.beginnerFriendly} checked={!!f.beginnerFriendly} />
            <FilterCheck name="oss" value="1" label={l.openSource} checked={!!f.openSource} />
          </FilterGroup>
          <FilterGroup legend={l.stage}>
            {enumKeys(projectStageLabels).map((v) => (
              <FilterCheck key={v} name="stage" value={v} label={messages.projects.labels.projectStage[v]} checked={f.stage.includes(v)} />
            ))}
          </FilterGroup>
          <FilterGroup legend={l.category}>
            {enumKeys(projectCategoryLabels).map((v) => (
              <FilterCheck key={v} name="category" value={v} label={messages.projects.labels.projectCategory[v]} checked={f.category.includes(v)} />
            ))}
          </FilterGroup>
          <FilterText name="tech" label={l.technologies} defaultValue={f.tech.join(", ")} placeholder="python, react" />
          <FilterGroup legend={l.collaboration}>
            {enumKeys(collaborationLabels).map((v) => (
              <FilterCheck key={v} name="collab" value={v} label={messages.projects.labels.collaboration[v]} checked={f.collaborationType.includes(v)} />
            ))}
          </FilterGroup>
        </FilterPanel>
      }
    >
      {r.items.length === 0 ? (
        <EmptyState title={t.noProjects} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {r.items.map((p) => (
            <ProjectCard key={p.id} project={p} />
          ))}
        </div>
      )}
    </Layout>
  );
}

async function Organizations({ sp }: { sp: SP }) {
  const f = {
    q: str(sp, "q"),
    type: enumList(sp, "orgType", orgTypeLabels),
    size: enumList(sp, "size", orgSizeLabels),
    industry: str(sp, "industry"),
    location: str(sp, "location"),
    tags: list(sp, "tags"),
    cursor: cursor(sp),
  };
  const [r, { t: messages }] = await Promise.all([searchOrganizations(f), getI18n()]);
  const t = messages.feed.discover;
  const l = t.filters;
  return (
    <Layout
      results={r}
      sp={sp}
      base="/discover"
      filters={
        <FilterPanel action="/discover" hidden={{ type: "organizations", q: f.q }}>
          <FilterGroup legend={l.type}>
            {enumKeys(orgTypeLabels).map((v) => (
              <FilterCheck key={v} name="orgType" value={v} label={messages.projects.labels.orgType[v]} checked={f.type.includes(v)} />
            ))}
          </FilterGroup>
          <FilterGroup legend={l.size}>
            {enumKeys(orgSizeLabels).map((v) => (
              <FilterCheck key={v} name="size" value={v} label={messages.projects.labels.orgSize[v]} checked={f.size.includes(v)} />
            ))}
          </FilterGroup>
          <FilterText name="industry" label={l.sector} defaultValue={f.industry} />
          <FilterText name="tags" label={l.specialization} defaultValue={f.tags.join(", ")} placeholder="fintech, design" />
          <FilterText name="location" label={l.location} defaultValue={f.location} />
        </FilterPanel>
      }
    >
      {r.items.length === 0 ? (
        <EmptyState title={t.noOrganizations} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {r.items.map((o) => (
            <OrgCard key={o.id} org={o} />
          ))}
        </div>
      )}
    </Layout>
  );
}

async function Posts({ viewer, sp }: { viewer: Viewer | null; sp: SP }) {
  const [r, { t: messages, fmt }] = await Promise.all([searchPosts(viewer, { q: str(sp, "q"), tag: str(sp, "tag"), cursor: cursor(sp) }), getI18n()]);
  const t = messages.feed.discover;
  return (
    <div className="mx-auto max-w-2xl">
      <p className="mb-3 text-[13px] text-muted">{resultCountText(r, t.posts, fmt)}</p>
      {r.items.length === 0 ? <EmptyState title={t.noPosts} /> : <PostList posts={r.items} signedIn={!!viewer} />}
      <Pagination page={r.page} hasMore={r.hasMore} nextCursor={r.nextCursor} baseHref="/discover" params={sp} />
    </div>
  );
}
