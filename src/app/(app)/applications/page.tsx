import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import Link from "next/link";
import { Inbox } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { listSentApplications } from "@/server/applications";
import { fill } from "@/lib/i18n/text";
import { withdrawApplicationAction } from "@/app/actions/opportunities";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, EmptyState, PageHeader, Tabs } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";
import { ownerOf } from "@/components/opportunity-card";
import { StatusTimeline, statusTone } from "@/components/application-status";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.applications.sentMetaTitle };
}

export default async function SentApplicationsPage() {
  const viewer = await requireViewerPage("/applications");
  const [apps, { t, fmt }] = await Promise.all([listSentApplications(viewer), getI18n()]);
  const s = t.projects.applications;
  const c = t.projects.common;
  const L = t.projects.labels;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={s.title} description={s.sentDescription} />
      <Tabs label={s.title} items={[{ href: "/applications", label: s.sent, active: true, count: apps.length }, { href: "/applications/received", label: s.received }]} />
      {apps.length === 0 ? (
        <EmptyState icon={<Inbox />} title={s.sentEmptyTitle} action={<ButtonLink href="/opportunities?sort=match" size="sm">{s.findOpportunities}</ButtonLink>}>
          {s.sentEmptyBody}
        </EmptyState>
      ) : (
        <ul className="flex flex-col gap-3">
          {apps.map((a) => {
            const owner = ownerOf(a.opportunity, c.aMember);
            return (
              <li key={a.id} className="panel flex flex-col gap-3 p-4 sm:flex-row">
                <div className="shrink-0">{owner.logo}</div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <Link href={`/opportunities/${a.opportunity.id}`} className="font-medium hover:underline">
                        {a.opportunity.title}
                      </Link>
                      <p className="text-xs text-muted">
                        {fill(s.sentMeta, { owner: owner.name, type: L.collaboration[a.opportunity.collaborationType], date: fmt.date(a.createdAt) })}
                        {a.organization && fill(s.asOrg, { name: a.organization.name })}
                      </p>
                    </div>
                    <Badge tone={statusTone(a.status)}>{L.applicationStatus[a.status]}</Badge>
                  </div>
                  <StatusTimeline events={a.events} />
                  <p className="mt-2 line-clamp-2 text-[13px] text-ink-2">{a.message}</p>
                  <div className="mt-2 flex items-center gap-3 text-xs text-muted">
                    <span>{fill(s.updated, { time: fmt.timeAgo(a.updatedAt) })}</span>
                    {["RECEIVED", "IN_REVIEW", "CONTACTED"].includes(a.status) && (
                      <ActionButton action={withdrawApplicationAction} fields={{ applicationId: a.id }} variant="ghost" confirm={c.withdrawConfirm}>
                        {c.withdraw}
                      </ActionButton>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
