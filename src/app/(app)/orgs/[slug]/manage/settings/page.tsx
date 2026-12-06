import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { orNotFound } from "@/server/page-utils";
import { requireViewerPage } from "@/server/auth/viewer";
import { getOrganizationForManage } from "@/server/organizations";
import { archiveOrgAction } from "@/app/actions/teams";
import { ActionButton } from "@/components/ui/action-button";
import { Panel, SectionTitle } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";
import { fill } from "@/lib/i18n/text";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.manage.orgSettingsTitle };
}

export default async function OrgSettingsPage({ params }: PageProps<"/orgs/[slug]/manage/settings">) {
  const { slug } = await params;
  const viewer = await requireViewerPage(`/orgs/${slug}/manage/settings`);
  const [{ org, role }, { t }] = await Promise.all([orNotFound(getOrganizationForManage(viewer, decodeURIComponent(slug))), getI18n()]);
  const s = t.projects.orgSettings;
  const archived = org.status === "ARCHIVED";
  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <SectionTitle>{s.title}</SectionTitle>
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={`/projects/new?org=${org.id}`} size="sm">
            {fill(s.newProjectFor, { name: org.name })}
          </ButtonLink>
          <ButtonLink href={`/opportunities/new?owner=org:${org.id}`} size="sm" variant="secondary">
            {t.projects.common.publishOpportunity}
          </ButtonLink>
        </div>
      </Panel>
      <Panel className="border-danger/30">
        <SectionTitle>{archived ? s.restoreTitle : s.archiveTitle}</SectionTitle>
        <p className="text-sm text-muted">
          {archived ? s.restoreBody : s.archiveBody}
        </p>
        {role === "OWNER" ? (
          <div className="mt-3">
            <ActionButton action={archiveOrgAction} fields={{ organizationId: org.id, archived: archived ? "false" : "true" }} variant={archived ? "primary" : "danger"} confirm={archived ? undefined : s.archiveConfirm}>
              {archived ? s.restore : s.archiveTitle}
            </ActionButton>
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted">{s.ownerOnly}</p>
        )}
      </Panel>
    </div>
  );
}
