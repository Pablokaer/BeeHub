import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import Link from "next/link";
import { Plus, Briefcase } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { listManagedOpportunities } from "@/server/opportunities";
import { fill } from "@/lib/i18n/text";
import { setOpportunityStatusAction } from "@/app/actions/opportunities";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, EmptyState, PageHeader, Tabs } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";
import { ownerOf } from "@/components/opportunity-card";
import type { OpportunityStatus } from "@/generated/prisma/enums";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.manageOpportunities.title };
}

const FILTERS = ["ALL", "OPEN", "DRAFT", "CLOSED", "FILLED", "ARCHIVED"] as const;

export default async function ManageOpportunitiesPage({ searchParams }: PageProps<"/opportunities/manage">) {
  const sp = await searchParams;
  const viewer = await requireViewerPage("/opportunities/manage");
  const status = (FILTERS.find((f) => f === sp.status) ?? "ALL") as OpportunityStatus | "ALL";
  const [items, { t, fmt }] = await Promise.all([listManagedOpportunities(viewer, { status }), getI18n()]);
  const s = t.projects.manageOpportunities;
  const c = t.projects.common;
  const statusLabels = t.projects.labels.opportunityStatus;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title={s.title}
        description={s.description}
        actions={
          <ButtonLink href="/opportunities/new" size="sm">
            <Plus className="size-4" aria-hidden /> {s.new}
          </ButtonLink>
        }
      />
      <Tabs label={s.statusLabel} items={FILTERS.map((f) => ({ href: f === "ALL" ? "/opportunities/manage" : `/opportunities/manage?status=${f}`, label: f === "ALL" ? s.all : statusLabels[f], active: status === f }))} />
      {items.length === 0 ? (
        <EmptyState icon={<Briefcase />} title={s.emptyTitle} action={<ButtonLink href="/opportunities/new" size="sm">{s.emptyAction}</ButtonLink>}>
          {s.emptyBody}
        </EmptyState>
      ) : (
        <ul className="panel divide-y divide-line">
          {items.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <Link href={`/opportunities/${o.id}`} className="font-medium hover:underline">
                  {o.title}
                </Link>
                <p className="text-xs text-muted">
                  {fill(s.updated, { owner: ownerOf(o, c.aMember).name, time: fmt.timeAgo(o.publishedAt ?? o.createdAt) })}
                </p>
              </div>
              <Badge tone={o.status === "OPEN" ? "success" : o.status === "DRAFT" ? "warn" : "neutral"}>{statusLabels[o.status]}</Badge>
              <Link href={`/applications/received?opportunity=${o.id}`} className="link text-[13px]">
                {fmt.count(o._count.applications, c.applications)}
              </Link>
              {o.status === "OPEN" ? (
                <ActionButton action={setOpportunityStatusAction} fields={{ opportunityId: o.id, status: "CLOSED" }}>
                  {s.close}
                </ActionButton>
              ) : o.status !== "ARCHIVED" && o.status !== "REMOVED" ? (
                <ActionButton action={setOpportunityStatusAction} fields={{ opportunityId: o.id, status: "OPEN" }}>
                  {o.status === "DRAFT" ? c.publish : c.reopen}
                </ActionButton>
              ) : null}
              <ButtonLink href={`/opportunities/${o.id}/edit`} size="sm" variant="ghost">
                {c.edit}
              </ButtonLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
