import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import Link from "next/link";
import { orNotFound } from "@/server/page-utils";
import { requireViewerPage } from "@/server/auth/viewer";
import { getProjectForManage } from "@/server/projects";
import { canManageMember, hasRank } from "@/server/authz";
import { fill } from "@/lib/i18n/text";
import { cancelInvitationAction, inviteToProjectAction, removeProjectMemberAction, transferProjectAction, updateProjectMemberAction } from "@/app/actions/teams";
import { Avatar } from "@/components/ui/avatar";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, Panel, SectionTitle } from "@/components/ui/misc";
import { InviteForm, MemberRoleSelect } from "@/components/team-controls";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.manage.team };
}

export default async function ProjectTeamPage({ params }: PageProps<"/projects/[slug]/manage/team">) {
  const { slug } = await params;
  const viewer = await requireViewerPage(`/projects/${slug}/manage/team`);
  const [{ project: p, role }, { t, fmt }] = await Promise.all([orNotFound(getProjectForManage(viewer, decodeURIComponent(slug))), getI18n()]);
  const tm = t.projects.team;
  const c = t.projects.common;
  const roleLabels = t.projects.labels.memberRole;
  const controls = { ...t.projects.teamControls, role: c.role, title: c.title, save: c.save };
  const canManage = hasRank(role, "ADMIN");

  return (
    <div className="flex flex-col gap-4">
      {canManage && (
        <Panel>
          <SectionTitle>{tm.inviteCollaborators}</SectionTitle>
          <InviteForm action={inviteToProjectAction} entityField={{ name: "projectId", value: p.id }} actorRole={role} roleLabels={roleLabels} t={controls} />
        </Panel>
      )}
      <Panel>
        <SectionTitle>{fill(tm.members, { count: p.members.length })}</SectionTitle>
        <ul className="divide-y divide-line">
          {p.members.map((m) => {
            const name = m.user.profile?.displayName ?? m.user.username;
            const manageable = canManage && m.user.id !== viewer.id && canManageMember(role, m.role);
            return (
              <li key={m.user.id} className="flex flex-wrap items-center gap-3 py-3">
                <Avatar seed={m.user.username} imageKey={m.user.profile?.avatarKey} art={m.user.profile?.avatarArt} size="sm" />
                <div className="min-w-0 flex-1">
                  <Link href={`/u/${m.user.username}`} className="text-sm font-medium hover:underline">
                    {name}
                  </Link>
                  <p className="text-xs text-muted">
                    {m.title ?? c.noTitle} · {fill(tm.joined, { time: fmt.timeAgo(m.joinedAt) })}
                    {m.opportunity && (
                      <>
                        {` · ${tm.via} `}
                        <Link href={`/opportunities/${m.opportunity.id}`} className="link-subtle">
                          {m.opportunity.title}
                        </Link>
                      </>
                    )}
                  </p>
                </div>
                {manageable ? (
                  <MemberRoleSelect action={updateProjectMemberAction} fields={{ projectId: p.id, userId: m.user.id }} role={m.role} actorRole={role} title={m.title} roleLabels={roleLabels} t={controls} />
                ) : (
                  <Badge tone={m.role === "OWNER" ? "accent" : "neutral"}>{roleLabels[m.role]}</Badge>
                )}
                {manageable && (
                  <ActionButton action={removeProjectMemberAction} fields={{ projectId: p.id, userId: m.user.id }} variant="ghost" confirm={c.removeConfirm}>
                    {c.remove}
                  </ActionButton>
                )}
                {role === "OWNER" && !p.organizationId && m.user.id !== viewer.id && (
                  <ActionButton action={transferProjectAction} fields={{ projectId: p.id, userId: m.user.id }} variant="ghost" confirm={c.makeOwnerConfirm}>
                    {c.makeOwner}
                  </ActionButton>
                )}
                {m.user.id === viewer.id && m.role !== "OWNER" && (
                  <ActionButton action={removeProjectMemberAction} fields={{ projectId: p.id, userId: viewer.id }} variant="ghost" confirm={tm.leaveProjectConfirm}>
                    {c.leave}
                  </ActionButton>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
      {p.invitations.length > 0 && (
        <Panel>
          <SectionTitle>{c.pendingInvitations}</SectionTitle>
          <ul className="divide-y divide-line">
            {p.invitations.map((i) => (
              <li key={i.id} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1 text-sm">
                  <span className="font-medium">{i.invitee.profile?.displayName}</span> <span className="text-muted">@{i.invitee.username}</span>
                  <p className="text-xs text-muted">
                    {roleLabels[i.role]}
                    {i.title ? ` · ${i.title}` : ""} · {fill(tm.sent, { time: fmt.timeAgo(i.createdAt) })}
                  </p>
                </div>
                {i.expired && <Badge tone="warn">{c.expired}</Badge>}
                {canManage && (
                  <ActionButton action={cancelInvitationAction} fields={{ invitationId: i.id }} variant="ghost">
                    {c.cancel}
                  </ActionButton>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
