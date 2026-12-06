import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import Link from "next/link";
import { ExternalLink, Inbox } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { listReceivedApplications, STATUS_FLOW } from "@/server/applications";
import { fill, rich } from "@/lib/i18n/text";
import { safeUrl } from "@/lib/text";
import { startConversationAction } from "@/app/actions/social";
import type { ApplicationStatus } from "@/generated/prisma/enums";
import { ActionButton } from "@/components/ui/action-button";
import { Avatar } from "@/components/ui/avatar";
import { Badge, EmptyState, PageHeader, Tabs, TagList } from "@/components/ui/misc";
import { StatusTimeline, statusTone } from "@/components/application-status";
import { StatusControl } from "./status-control";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.applications.receivedMetaTitle };
}

const STATUSES: ApplicationStatus[] = ["RECEIVED", "IN_REVIEW", "CONTACTED", "ACCEPTED", "REJECTED"];

export default async function ReceivedApplicationsPage({ searchParams }: PageProps<"/applications/received">) {
  const sp = await searchParams;
  const viewer = await requireViewerPage("/applications/received");
  const opportunityId = typeof sp.opportunity === "string" ? sp.opportunity : undefined;
  const status = STATUSES.find((s) => s === sp.status);
  const [all, apps, { t, fmt }] = await Promise.all([listReceivedApplications(viewer, { opportunityId }), listReceivedApplications(viewer, { opportunityId, status }), getI18n()]);
  const s = t.projects.applications;
  const statusLabels = t.projects.labels.applicationStatus;
  const opportunities = [...new Map(all.map((a) => [a.opportunity.id, a.opportunity])).values()];
  const q = (s?: string) => {
    const p = new URLSearchParams();
    if (opportunityId) p.set("opportunity", opportunityId);
    if (s) p.set("status", s);
    const str = p.toString();
    return `/applications/received${str ? `?${str}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={s.title} description={s.receivedDescription} />
      <Tabs label={s.title} items={[{ href: "/applications", label: s.sent }, { href: "/applications/received", label: s.received, active: true, count: all.length }]} />
      {opportunities.length > 1 || opportunityId ? (
        <form action="/applications/received" className="mb-3 flex flex-wrap items-center gap-2">
          <label htmlFor="opp-filter" className="text-[13px] text-muted">
            {s.opportunity}
          </label>
          <select id="opp-filter" name="opportunity" defaultValue={opportunityId ?? ""} className="h-8 max-w-xs rounded-md border border-line-strong bg-surface px-2 text-[13px]">
            <option value="">{s.allOpportunities}</option>
            {opportunities.map((o) => (
              <option key={o.id} value={o.id}>
                {o.title}
              </option>
            ))}
          </select>
          <button type="submit" className="h-8 rounded-md border border-line-strong bg-surface px-2.5 text-[13px] hover:bg-sunken">
            {s.filter}
          </button>
        </form>
      ) : null}
      <div className="mb-4 flex flex-wrap gap-1.5">
        <Link href={q()} className={`rounded-full border px-2.5 py-1 text-[12px] ${!status ? "border-accent bg-accent-soft text-accent" : "border-line text-ink-2"}`}>
          {fill(s.allActive, { count: all.length })}
        </Link>
        {STATUSES.map((st) => {
          const n = all.filter((a) => a.status === st).length;
          return (
            <Link key={st} href={q(st)} className={`rounded-full border px-2.5 py-1 text-[12px] ${status === st ? "border-accent bg-accent-soft text-accent" : "border-line text-ink-2"}`}>
              {statusLabels[st]} ({n})
            </Link>
          );
        })}
      </div>
      {apps.length === 0 ? (
        <EmptyState icon={<Inbox />} title={s.receivedEmptyTitle}>
          {s.receivedEmptyBody}
        </EmptyState>
      ) : (
        <ul className="flex flex-col gap-3">
          {apps.map((a) => {
            const name = a.applicant.profile?.displayName ?? a.applicant.username;
            const link = safeUrl(a.portfolioUrl);
            return (
              <li key={a.id} className="panel flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <Avatar seed={a.applicant.username} imageKey={a.applicant.profile?.avatarKey} art={a.applicant.profile?.avatarArt} size="md" />
                  <div className="min-w-0 flex-1">
                    <Link href={`/u/${a.applicant.username}`} className="link-subtle font-semibold">
                      {name}
                    </Link>
                    {a.organization && (
                      <span className="text-sm text-muted">
                        {" "}
                        {rich(s.onBehalfOf, {
                          org: (
                            <Link href={`/o/${a.organization.slug}`} className="link-subtle font-medium text-ink-2">
                              {a.organization.name}
                            </Link>
                          ),
                        })}
                      </span>
                    )}
                    {a.applicant.profile?.headline && <p className="text-[13px] text-ink-2">{a.applicant.profile.headline}</p>}
                    <p className="text-xs text-muted">
                      {rich(s.forOpportunity, {
                        opportunity: (
                          <Link href={`/opportunities/${a.opportunity.id}`} className="link-subtle">
                            {a.opportunity.title}
                          </Link>
                        ),
                        time: fmt.timeAgo(a.createdAt),
                      })}
                    </p>
                  </div>
                  <Badge tone={statusTone(a.status)}>{statusLabels[a.status]}</Badge>
                </div>
                {a.applicant.skills.length > 0 && <TagList tags={a.applicant.skills.map((s) => s.tag)} max={8} />}
                <p className="prose-plain rounded-md border border-line p-3 text-sm text-ink-2">{a.message}</p>
                {link && (
                  <a href={link} target="_blank" rel="noopener noreferrer nofollow" className="link inline-flex items-center gap-1 text-[13px]">
                    <ExternalLink className="size-3.5" aria-hidden /> {new URL(link).hostname}
                  </a>
                )}
                <StatusTimeline events={a.events} />
                <div className="flex flex-wrap items-center gap-2">
                  <ActionButton action={startConversationAction} fields={{ userId: a.applicant.id }}>
                    {fill(t.projects.common.messageName, { name: name.split(" ")[0] ?? name })}
                  </ActionButton>
                </div>
                <StatusControl applicationId={a.id} next={STATUS_FLOW[a.status]} hasProject={!!a.opportunity.projectId} statusLabels={statusLabels} t={s} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
