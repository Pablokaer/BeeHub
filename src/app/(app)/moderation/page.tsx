import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { requireStaffPage } from "@/server/auth/viewer";
import { backgroundJobsOverview, listAuditLog, listReports, moderationStats } from "@/server/moderation";
import { listAppeals } from "@/server/appeals";
import { reportReasonLabels } from "@/lib/constants";
import { timeAgo } from "@/lib/format";
import { resolveAppealAction, resolveReportAction, revealAuditNetworkAction } from "@/app/actions/social";
import { AuditNetwork } from "./audit-network";
import { AUDIT_LOG_IP_RETENTION_DAYS } from "@/server/retention";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, EmptyState, PageHeader, Panel, Stat, Tabs } from "@/components/ui/misc";
import type { ReportStatus } from "@/generated/prisma/enums";

export const metadata: Metadata = { title: "Moderation" };

/** Reports filed by the spam check rather than by a member. */
const isAutoReport = (r: { automatic: boolean }) => r.automatic;

export default async function ModerationPage({ searchParams }: PageProps<"/moderation">) {
  const sp = await searchParams;
  const tab = sp.tab === "audit" ? "audit" : sp.tab === "jobs" ? "jobs" : sp.tab === "resolved" ? "resolved" : sp.tab === "appeals" ? "appeals" : "open";
  // Staff only, with two-factor on and a code entered in the last few minutes (SEC-09).
  const viewer = await requireStaffPage(tab === "open" ? "/moderation" : `/moderation?tab=${tab}`);
  const stats = await moderationStats(viewer);
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Moderation" description={`${stats.open} open reports · ${stats.users} active members · ${stats.posts} posts · ${stats.projects} projects`} />
      <Tabs
        label="Moderation"
        items={[
          { href: "/moderation", label: "Open reports", active: tab === "open", count: stats.open },
          { href: "/moderation?tab=resolved", label: "Resolved", active: tab === "resolved" },
          { href: "/moderation?tab=appeals", label: "Appeals", active: tab === "appeals" },
          { href: "/moderation?tab=audit", label: "Audit log", active: tab === "audit" },
          { href: "/moderation?tab=jobs", label: "Background jobs", active: tab === "jobs" },
          ...(viewer.role === "ADMIN" ? [{ href: "/moderation/staff", label: "Staff" }] : []),
        ]}
      />
      {tab === "audit" ? (
        <Audit viewerPromise={viewer} />
      ) : tab === "appeals" ? (
        <Appeals viewer={viewer} />
      ) : tab === "jobs" ? (
        <BackgroundJobs viewer={viewer} />
      ) : (
        <Reports viewer={viewer} status={tab === "open" ? "OPEN" : "ACTIONED"} />
      )}
    </div>
  );
}

async function Reports({ viewer, status }: { viewer: Parameters<typeof listReports>[0]; status: ReportStatus }) {
  const reports = await listReports(viewer, status);
  if (reports.length === 0) return <EmptyState icon={<ShieldCheck />} title="Nothing to review" />;
  return (
    <ul className="flex flex-col gap-3">
      {reports.map((r) => (
        <li key={r.id} className="panel p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold">
                {r.target.href ? (
                  <Link href={r.target.href} className="hover:underline">
                    {r.target.title}
                  </Link>
                ) : (
                  r.target.title
                )}
              </p>
              <p className="text-xs text-muted">
                {r.targetType} · {isAutoReport(r) ? "flagged automatically" : `reported by @${r.reporter?.username ?? "deleted"}`} · {timeAgo(r.createdAt)} · current status {r.target.status}
              </p>
            </div>
            <Badge tone="danger">{reportReasonLabels[r.reason]}</Badge>
          </div>
          {r.target.body && <p className="prose-plain mt-2 line-clamp-4 rounded-md bg-sunken p-2.5 text-[13px] text-ink-2">{r.target.body}</p>}
          {r.target.fromEvidence && r.evidence && (
            <p className="mt-1 text-xs text-muted">
              Copy kept as evidence when it was reported ({timeAgo(r.evidence.capturedAt)}), written by @{r.evidence.authorUsername ?? "unknown"}
            </p>
          )}
          {r.details && <p className="mt-2 text-[13px]"><span className="font-medium">{isAutoReport(r) ? "Signals: " : "Reporter: "}</span>{r.details}</p>}
          {r.status === "OPEN" ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {r.targetType !== "USER" && (
                <ActionButton action={resolveReportAction} fields={{ reportId: r.id, action: "remove_content" }} variant="danger" confirm="Remove content?">
                  Remove content
                </ActionButton>
              )}
              {r.targetType === "USER" && (
                <ActionButton action={resolveReportAction} fields={{ reportId: r.id, action: "suspend_user" }} variant="danger" confirm="Suspend account?">
                  Suspend account
                </ActionButton>
              )}
              <ActionButton action={resolveReportAction} fields={{ reportId: r.id, action: "dismiss" }}>
                Dismiss
              </ActionButton>
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted">
              Resolved by @{r.resolvedBy?.username} {r.resolvedAt ? timeAgo(r.resolvedAt) : ""}
              {r.resolutionNote ? ` · ${r.resolutionNote}` : ""}
              {r.target.status === "REMOVED" || r.target.status === "SUSPENDED" ? (
                <span className="ml-2 inline-block">
                  <ActionButton action={resolveReportAction} fields={{ reportId: r.id, action: "restore" }} variant="ghost">
                    Restore
                  </ActionButton>
                </span>
              ) : null}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

async function Appeals({ viewer }: { viewer: Parameters<typeof listAppeals>[0] }) {
  const appeals = await listAppeals(viewer);
  if (appeals.length === 0) return <EmptyState icon={<ShieldCheck />} title="No appeals to review" />;
  return (
    <ul className="flex flex-col gap-3">
      {appeals.map((a) => (
        <li key={a.id} className="panel p-4">
          <p className="text-sm font-semibold">
            {a.targetType === "USER" ? "Account suspension" : `Removed ${a.target?.noun ?? "content"}`} · appeal by @{a.user.username}
          </p>
          <p className="text-xs text-muted">
            {timeAgo(a.createdAt)} · current status {a.target?.status ?? "DELETED"}
            {a.decisionReason ? ` · original reason: ${a.decisionReason}` : ""}
          </p>
          <p className="prose-plain mt-2 rounded-md bg-sunken p-2.5 text-[13px] text-ink-2">{a.message}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <ActionButton action={resolveAppealAction} fields={{ appealId: a.id, decision: "overturn" }} confirm="Reverse the decision?">
              {a.targetType === "USER" ? "Lift suspension" : "Restore content"}
            </ActionButton>
            <ActionButton action={resolveAppealAction} fields={{ appealId: a.id, decision: "uphold" }}>
              Keep decision
            </ActionButton>
          </div>
        </li>
      ))}
    </ul>
  );
}

async function Audit({ viewerPromise }: { viewerPromise: Parameters<typeof listAuditLog>[0] }) {
  const rows = await listAuditLog(viewerPromise, 150);
  return (
    <>
      <Panel className="overflow-x-auto p-0">
        <table className="w-full text-[13px]">
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" className="px-4 py-2 font-semibold">When</th>
              <th scope="col" className="px-4 py-2 font-semibold">Actor</th>
              <th scope="col" className="px-4 py-2 font-semibold">Action</th>
              <th scope="col" className="px-4 py-2 font-semibold">Entity</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap px-4 py-2 text-muted">{timeAgo(r.createdAt)}</td>
                <td className="px-4 py-2">{r.actor ? `@${r.actor.username}` : "system"}</td>
                <td className="px-4 py-2 font-mono text-xs">{r.action}</td>
                <td className="px-4 py-2 font-mono text-xs text-muted">
                  {r.entityType}
                  {r.entityId ? `:${r.entityId.slice(0, 10)}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      {viewerPromise.role === "ADMIN" && <AuditNetwork action={revealAuditNetworkAction} ipRetentionDays={AUDIT_LOG_IP_RETENTION_DAYS} />}
    </>
  );
}

async function BackgroundJobs({ viewer }: { viewer: Parameters<typeof backgroundJobsOverview>[0] }) {
  const { counts, dead, scheduled } = await backgroundJobsOverview(viewer);
  return (
    <div className="flex flex-col gap-3">
      <Panel className="flex flex-wrap gap-x-5 gap-y-1 p-4" aria-labelledby="jobs-counts">
        <h2 id="jobs-counts" className="sr-only">Jobs by status</h2>
        <Stat label="pending" value={counts.PENDING} />
        <Stat label="running" value={counts.RUNNING} />
        <Stat label="retrying" value={counts.FAILED} />
        <Stat label="dead" value={counts.DEAD} />
        <Stat label="done" value={counts.DONE} />
      </Panel>
      <Panel className="overflow-x-auto p-0" aria-labelledby="jobs-scheduled">
        <h2 id="jobs-scheduled" className="px-4 pt-3 text-sm font-semibold">Scheduled tasks</h2>
        <table className="w-full text-[13px]">
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" className="px-4 py-2 font-semibold">Task</th>
              <th scope="col" className="px-4 py-2 font-semibold">Every</th>
              <th scope="col" className="px-4 py-2 font-semibold">Last success</th>
              <th scope="col" className="px-4 py-2 font-semibold">Last failure</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {scheduled.map((t) => (
              <tr key={t.name}>
                <td className="px-4 py-2">
                  <span className="font-mono text-xs">{t.name}</span>
                  <span className="block text-xs text-muted">{t.description}</span>
                </td>
                <td className="whitespace-nowrap px-4 py-2">{formatInterval(t.everyMs)}</td>
                <td className="whitespace-nowrap px-4 py-2 text-muted">{t.lastSuccessAt ? timeAgo(t.lastSuccessAt) : "none in the last 7 days"}</td>
                <td className="px-4 py-2 text-muted">
                  {t.lastFailure ? (
                    <>
                      {timeAgo(t.lastFailure.at)} <Badge tone={t.lastFailure.status === "DEAD" ? "danger" : "warn"}>{t.lastFailure.status === "DEAD" ? "dead" : "retrying"}</Badge>
                      <span className="block font-mono text-xs">{(t.lastFailure.error ?? "").slice(0, 200)}</span>
                    </>
                  ) : (
                    "none"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      {dead.length === 0 ? (
        <EmptyState icon={<ShieldCheck />} title="No dead jobs" />
      ) : (
        <Panel className="overflow-x-auto p-0" aria-labelledby="jobs-dead">
          <h2 id="jobs-dead" className="px-4 pt-3 text-sm font-semibold">Recent dead jobs</h2>
          <table className="w-full text-[13px]">
            <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="px-4 py-2 font-semibold">Failed</th>
                <th scope="col" className="px-4 py-2 font-semibold">Type</th>
                <th scope="col" className="px-4 py-2 font-semibold">Attempts</th>
                <th scope="col" className="px-4 py-2 font-semibold">Last error</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {dead.map((j) => (
                <tr key={j.id}>
                  <td className="whitespace-nowrap px-4 py-2 text-muted">{timeAgo(j.updatedAt)}</td>
                  <td className="px-4 py-2 font-mono text-xs">{j.type}</td>
                  <td className="px-4 py-2">{j.attempts}</td>
                  <td className="px-4 py-2 font-mono text-xs text-muted">{(j.lastError ?? "").slice(0, 200)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </div>
  );
}

function formatInterval(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes % 1440 === 0) return minutes === 1440 ? "day" : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "hour" : `${minutes / 60} hours`;
  return minutes === 1 ? "minute" : `${minutes} minutes`;
}
