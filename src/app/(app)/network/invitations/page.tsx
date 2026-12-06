import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import Link from "next/link";
import { MailOpen } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { listMyInvitations } from "@/server/invitations";
import { listConnectionRequests, listFollowRequests } from "@/server/social/graph";
import { respondInvitationAction } from "@/app/actions/teams";
import { rich } from "@/lib/i18n/text";
import { EntityLogo } from "@/components/ui/avatar";
import { required } from "@/lib/invariant";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, EmptyState, PageHeader } from "@/components/ui/misc";
import { NetworkTabs } from "../tabs";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.invitations.metaTitle };
}

export default async function InvitationsPage() {
  const viewer = await requireViewerPage("/network/invitations");
  const [invitations, { incoming }, follows, { t, fmt }] = await Promise.all([listMyInvitations(viewer), listConnectionRequests(viewer), listFollowRequests(viewer), getI18n()]);
  const s = t.projects.invitations;
  const c = t.projects.common;
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={s.title} />
      <NetworkTabs active="invitations" counts={{ requests: incoming.length + follows.length, invitations: invitations.filter((i) => !i.expired).length }} />
      {invitations.length === 0 ? (
        <EmptyState icon={<MailOpen />} title={s.emptyTitle}>{s.emptyBody}</EmptyState>
      ) : (
        <ul className="flex flex-col gap-3">
          {invitations.map((i) => {
            const entity = i.project ? { name: i.project.name, href: `/p/${i.project.slug}`, logo: i.project.logoKey, kind: "project" as const, about: i.project.summary } : orgEntity(required(i.organization, "Invitation has neither a project nor an organization"));
            return (
              <li key={i.id} className="panel flex flex-wrap items-start gap-3 p-4">
                <EntityLogo name={entity.name} imageKey={entity.logo} kind={entity.kind} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm">
                    {rich(s.invited, {
                      inviter: <span className="font-medium">{i.inviter?.profile?.displayName ?? s.someone}</span>,
                      entity: (
                        <Link href={entity.href} className="font-semibold hover:underline">
                          {entity.name}
                        </Link>
                      ),
                      role: <strong>{i.title ?? t.projects.labels.memberRole[i.role]}</strong>,
                    })}
                  </p>
                  {entity.about && <p className="text-[13px] text-muted">{entity.about}</p>}
                  {i.message && <p className="prose-plain mt-1 text-[13px] text-ink-2">“{i.message}”</p>}
                  <p className="mt-1 text-xs text-muted">
                    {fmt.timeAgo(i.createdAt)}
                    {i.expired && ` · ${s.expiredNote}`}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {i.expired ? (
                    <Badge tone="warn">{c.expired}</Badge>
                  ) : (
                    <ActionButton action={respondInvitationAction} fields={{ invitationId: i.id, accept: "true" }} variant="primary">
                      {s.join}
                    </ActionButton>
                  )}
                  <ActionButton action={respondInvitationAction} fields={{ invitationId: i.id, accept: "false" }}>
                    {i.expired ? s.dismiss : s.decline}
                  </ActionButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

type InvitedOrg = NonNullable<Awaited<ReturnType<typeof listMyInvitations>>[number]["organization"]>;

function orgEntity(org: InvitedOrg) {
  return { name: org.name, href: `/o/${org.slug}`, logo: org.logoKey, kind: "org" as const, about: org.tagline };
}
