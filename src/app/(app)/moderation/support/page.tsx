import type { Metadata } from "next";
import Link from "next/link";
import { Inbox } from "lucide-react";
import { requireStaffPage } from "@/server/auth/viewer";
import { listSupportRequests, supportReference } from "@/server/support";
import { setSupportRequestHandledAction } from "@/app/actions/support";
import { SUPPORT_CATEGORIES } from "@/lib/contact";
import { timeAgo } from "@/lib/format";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, EmptyState, PageHeader, Tabs } from "@/components/ui/misc";

export const metadata: Metadata = { title: "Support requests" };

/**
 * Messages sent through the public /contact form (LAUNCH-10). Each one is also forwarded to its team
 * address; this inbox is the record, and where staff mark them handled. Replies go from the team
 * mailbox, never from the app. Its own route, so the shared moderation tabs stay untouched.
 */
export default async function SupportRequestsPage({ searchParams }: PageProps<"/moderation/support">) {
  const { tab } = await searchParams;
  const handled = tab === "handled";
  const viewer = await requireStaffPage(handled ? "/moderation/support?tab=handled" : "/moderation/support");
  const requests = await listSupportRequests(viewer, { handled });
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow={<Link href="/moderation" className="link">Moderation</Link>}
        title="Support requests"
        description="Sent through the contact form. Reply from the team mailbox, then mark them handled."
        actions={viewer.role === "ADMIN" ? <Link href="/moderation/recovery" className="link text-sm">Account recovery tool</Link> : undefined}
      />
      <Tabs
        label="Support requests"
        items={[
          { href: "/moderation/support", label: "Open", active: !handled },
          { href: "/moderation/support?tab=handled", label: "Handled", active: handled },
        ]}
      />
      {requests.length === 0 ? (
        <EmptyState icon={<Inbox />} title={handled ? "No handled requests" : "No open requests"} />
      ) : (
        <ul className="flex flex-col gap-3">
          {requests.map((r) => (
            <li key={r.id} className="panel p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold">{r.subject}</p>
                  <p className="text-xs text-muted">
                    #{supportReference(r.id)} · {r.name} &lt;{r.email}&gt; · {timeAgo(r.createdAt)}
                    {r.notifiedAt ? " · forwarded to the team address" : " · not forwarded yet"}
                  </p>
                </div>
                <Badge tone={r.category === "TAKEDOWN" || r.category === "ABUSE" || r.category === "SECURITY" ? "danger" : "neutral"}>{SUPPORT_CATEGORIES[r.category].label}</Badge>
              </div>
              {r.url && (
                <p className="mt-2 break-all text-[13px]">
                  <span className="font-medium">About: </span>
                  {r.url}
                </p>
              )}
              <p className="prose-plain mt-2 whitespace-pre-wrap rounded-md bg-sunken p-2.5 text-[13px] text-ink-2">{r.message}</p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <ActionButton action={setSupportRequestHandledAction} fields={{ requestId: r.id, handled: String(!handled) }}>
                  {handled ? "Reopen" : "Mark handled"}
                </ActionButton>
                {r.category === "ACCOUNT_RECOVERY" && viewer.role === "ADMIN" && (
                  <span className="text-xs text-muted">
                    Verify identity out of band first (docs/ops/account-recovery.md), then use the{" "}
                    <Link href="/moderation/recovery" className="link">
                      recovery tool
                    </Link>
                    .
                  </span>
                )}
                {handled && r.handledAt && <span className="text-xs text-muted">Handled {timeAgo(r.handledAt)}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
