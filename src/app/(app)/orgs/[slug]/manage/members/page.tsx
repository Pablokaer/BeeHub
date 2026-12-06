import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import Link from "next/link";
import { orNotFound } from "@/server/page-utils";
import { requireViewerPage } from "@/server/auth/viewer";
import { getOrganizationForManage } from "@/server/organizations";
import { canManageMember, hasRank } from "@/server/authz";
import { fill } from "@/lib/i18n/text";
import { cancelInvitationAction, inviteToOrgAction, removeOrgMemberAction, transferOrgAction, updateOrgMemberAction } from "@/app/actions/teams";
import { Avatar } from "@/components/ui/avatar";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, Panel, SectionTitle } from "@/components/ui/misc";
import { InviteForm, MemberRoleSelect } from "@/components/team-controls";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.manage.members };
}

export default async function OrgMembersPage({ params }: PageProps<"/orgs/[slug]/manage/members">) {
  const { slug } = await params;
  const viewer = await requireViewerPage(`/orgs/${slug}/manage/members`);
  const [{ org, role }, { t, fmt }] = await Promise.all([orNotFound(getOrganizationForManage(viewer, decodeURIComponent(slug))), getI18n()]);
  const tm = t.projects.team;
  const c = t.projects.common;
  const roleLabels = t.projects.labels.memberRole;
  const controls = { ...t.projects.teamControls, role: c.role, title: c.title, save: c.save };
  const canManage = hasRank(role, "ADMIN");
  return (
    <div className="flex flex-col gap-4">
      {canManage && (
        <Panel>
          <SectionTitle>{tm.inviteMembers}</SectionTitle>
          <p className="mb-3 text-[13px] text-muted">{tm.rolesHelp}</p>
          <InviteForm action={inviteToOrgAction} entityField={{ name: "organizationId", value: org.id }} actorRole={role} roleLabels={roleLabels} t={controls} />
        </Panel>
      )}
      <Panel>
        <SectionTitle>{fill(tm.members, { count: org.members.length })}</SectionTitle>
        <ul className="divide-y divide-line">
          {org.members.map((m) => {
            const name = m.user.profile?.displayName ?? m.user.username;
            const manageable = canManage && m.user.id !== viewer.id && canManageMember(role, m.role);
            return (
              <li key={m.user.id} className="flex flex-wrap items-center gap-3 py-3">
                <Avatar seed={m.user.username} imageKey={m.user.profile?.avatarKey} art={m.user.profile?.avatarArt} size="sm" />
                <div className="min-w-0 flex-1">
                  <Link href={`/u/${m.user.username}`} className="text-sm font-medium hover:underline">
                    {name}
                  </Link>
                  <p className="text-xs text-muted">{m.title ?? m.user.profile?.headline ?? ""}</p>
                </div>
                {manageable ? (
                  <MemberRoleSelect action={updateOrgMemberAction} fields={{ organizationId: org.id, userId: m.user.id }} role={m.role} actorRole={role} roleLabels={roleLabels} t={controls} />
                ) : (
                  <Badge tone={m.role === "OWNER" ? "accent" : "neutral"}>{roleLabels[m.role]}</Badge>
                )}
                {manageable && (
                  <ActionButton action={removeOrgMemberAction} fields={{ organizationId: org.id, userId: m.user.id }} variant="ghost" confirm={c.removeConfirm}>
                    {c.remove}
                  </ActionButton>
                )}
                {role === "OWNER" && m.user.id !== viewer.id && (
                  <ActionButton action={transferOrgAction} fields={{ organizationId: org.id, userId: m.user.id }} variant="ghost" confirm={c.makeOwnerConfirm}>
                    {c.makeOwner}
                  </ActionButton>
                )}
                {m.user.id === viewer.id && m.role !== "OWNER" && (
                  <ActionButton action={removeOrgMemberAction} fields={{ organizationId: org.id, userId: viewer.id }} variant="ghost" confirm={tm.leaveConfirm}>
                    {c.leave}
                  </ActionButton>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
      {org.invitations.length > 0 && (
        <Panel>
          <SectionTitle>{c.pendingInvitations}</SectionTitle>
          <ul className="divide-y divide-line">
            {org.invitations.map((i) => (
              <li key={i.id} className="flex items-center gap-3 py-2.5 text-sm">
                <span className="flex-1">
                  {i.invitee.profile?.displayName} <span className="text-muted">@{i.invitee.username} · {roleLabels[i.role]} · {fmt.timeAgo(i.createdAt)}</span>
                </span>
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
