import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { Plus, Search, Briefcase } from "lucide-react";
import { getViewer } from "@/server/auth/viewer";
import { searchOpportunities } from "@/server/search";
import { enumKeys, PAGE_SIZE } from "@/lib/constants";
import { fill } from "@/lib/i18n/text";
import { bool, cursor, enumList, list, str, type SP } from "@/lib/search-params";
import { OpportunityCard } from "@/components/opportunity-card";
import { FilterCheck, FilterGroup, FilterPanel, FilterRadio, FilterText } from "@/components/filters";
import { PositionPicker } from "@/components/position-picker";
import { isPositionId } from "@/lib/positions";
import { EmptyState, PageHeader, Pagination } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.opportunities.metaTitle };
}

export default async function OpportunitiesPage({ searchParams }: PageProps<"/opportunities">) {
  const sp = (await searchParams) as SP;
  const [viewer, { t, fmt }] = await Promise.all([getViewer(), getI18n()]);
  const s = t.projects.opportunities;
  const { collaboration: collaborationLabels, experience: experienceLabels, opportunityCategory: opportunityCategoryLabels, workMode: workModeLabels } = t.projects.labels;
  const f = {
    q: str(sp, "q"),
    position: list(sp, "position").filter(isPositionId),
    skills: list(sp, "skills"),
    category: enumList(sp, "category", opportunityCategoryLabels),
    collaborationType: enumList(sp, "type", collaborationLabels),
    workMode: enumList(sp, "mode", workModeLabels),
    experience: enumList(sp, "level", experienceLabels),
    paid: bool(sp, "paid"),
    owner: (["project", "org", "person"] as const).find((o) => o === str(sp, "owner")),
    location: str(sp, "location"),
    sort: (["recent", "deadline", "match"] as const).find((s) => s === str(sp, "sort")) ?? "recent",
    cursor: cursor(sp),
  };
  const results = await searchOpportunities(viewer, { ...f, sort: f.sort === "match" && !viewer ? "recent" : f.sort });
  // Rows up to the end of this page, with "+" while another page exists (like resultCountLabel).
  const shown = (results.page - 1) * PAGE_SIZE + results.items.length;
  const countLabel = results.items.length === 0 ? s.none : results.hasMore ? fill(s.countMore, { count: fmt.number(shown) }) : fmt.count(shown, s.count);

  return (
    <div>
      <PageHeader
        title={s.title}
        description={s.description}
        actions={
          viewer && (
            <ButtonLink href="/opportunities/new" size="sm">
              <Plus className="size-4" aria-hidden /> {t.projects.common.publishOpportunity}
            </ButtonLink>
          )
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside aria-label={s.filters}>
          <FilterPanel action="/opportunities" hidden={{ q: f.q, sort: f.sort !== "recent" ? f.sort : undefined }}>
            <div>
              <p className="mb-1.5 text-[13px] font-medium text-ink-2" id="filter-position-label">
                {s.position}
              </p>
              <PositionPicker name="position" multiple defaultValue={f.position} label={s.positionFilter} placeholder={s.positionPlaceholder} />
            </div>
            <FilterText name="skills" label={s.skills} defaultValue={f.skills.join(", ")} placeholder={s.skillsPlaceholder} />
            <FilterGroup legend={s.collaboration}>
              {enumKeys(collaborationLabels).map((v) => (
                <FilterCheck key={v} name="type" value={v} label={collaborationLabels[v]} checked={f.collaborationType.includes(v)} />
              ))}
            </FilterGroup>
            <FilterGroup legend={s.compensation}>
              <FilterRadio name="paid" value="" label={s.any} checked={f.paid === undefined} />
              <FilterRadio name="paid" value="1" label={s.paid} checked={f.paid === true} />
              <FilterRadio name="paid" value="0" label={s.unpaid} checked={f.paid === false} />
            </FilterGroup>
            <FilterGroup legend={s.workMode}>
              {enumKeys(workModeLabels).map((v) => (
                <FilterCheck key={v} name="mode" value={v} label={workModeLabels[v]} checked={f.workMode.includes(v)} />
              ))}
            </FilterGroup>
            <FilterGroup legend={s.experience}>
              {enumKeys(experienceLabels).map((v) => (
                <FilterCheck key={v} name="level" value={v} label={experienceLabels[v]} checked={f.experience.includes(v)} />
              ))}
            </FilterGroup>
            <FilterGroup legend={t.projects.common.category}>
              {enumKeys(opportunityCategoryLabels).map((v) => (
                <FilterCheck key={v} name="category" value={v} label={opportunityCategoryLabels[v]} checked={f.category.includes(v)} />
              ))}
            </FilterGroup>
            <FilterGroup legend={s.publishedBy}>
              <FilterRadio name="owner" value="" label={s.anyone} checked={!f.owner} />
              <FilterRadio name="owner" value="project" label={s.projects} checked={f.owner === "project"} />
              <FilterRadio name="owner" value="org" label={s.organizations} checked={f.owner === "org"} />
              <FilterRadio name="owner" value="person" label={s.individuals} checked={f.owner === "person"} />
            </FilterGroup>
            <FilterText name="location" label={t.projects.common.location} defaultValue={f.location} placeholder={s.locationPlaceholder} />
          </FilterPanel>
        </aside>
        <section aria-label={s.results} className="min-w-0">
          <form action="/opportunities" className="mb-3 flex flex-wrap items-center gap-2" role="search">
            {Object.entries(sp).map(([k, v]) =>
              k === "q" || k === "sort" || k === "page" || k === "cursor" ? null : (Array.isArray(v) ? v : [v]).map((x, i) => (x ? <input key={`${k}-${i}`} type="hidden" name={k} value={x} /> : null)),
            )}
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <label htmlFor="opp-q" className="sr-only">
                {s.searchLabel}
              </label>
              <input id="opp-q" name="q" type="search" defaultValue={f.q} placeholder={s.searchPlaceholder} className="h-10 w-full rounded-lg border border-line-strong bg-surface pl-8 pr-3 text-sm focus:border-accent" />
            </div>
            <label htmlFor="opp-sort" className="sr-only">
              {s.sort}
            </label>
            <select id="opp-sort" name="sort" defaultValue={f.sort} className="h-10 rounded-lg border border-line-strong bg-surface px-2 text-sm">
              <option value="recent">{s.recent}</option>
              <option value="deadline">{s.deadline}</option>
              {viewer && <option value="match">{s.match}</option>}
            </select>
            <button type="submit" className="h-10 rounded-lg border border-line-strong bg-surface px-3 text-sm hover:bg-sunken">
              {s.search}
            </button>
          </form>
          <p className="mb-3 text-[13px] text-muted" aria-live="polite">
            {countLabel}
          </p>
          {results.scoring && (
            <p className="mb-3 rounded-lg border border-line bg-sunken px-3 py-2 text-[13px] text-ink-2" role="status">
              {s.scoring}
            </p>
          )}
          {results.items.length === 0 ? (
            <EmptyState icon={<Briefcase />} title={s.emptyTitle} action={<ButtonLink href="/opportunities" variant="secondary" size="sm">{s.clear}</ButtonLink>}>
              {s.emptyBody}
            </EmptyState>
          ) : (
            <div className="flex flex-col gap-3">
              {results.items.map((o) => (
                <OpportunityCard key={o.id} opportunity={o} match={o.match} />
              ))}
            </div>
          )}
          <Pagination page={results.page} hasMore={results.hasMore} nextCursor={results.nextCursor} baseHref="/opportunities" params={sp} />
        </section>
      </div>
    </div>
  );
}
