import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { orNotFound } from "@/server/page-utils";
import { requireViewerPage } from "@/server/auth/viewer";
import { getProjectForManage } from "@/server/projects";
import { archiveProjectAction } from "@/app/actions/teams";
import { ActionButton } from "@/components/ui/action-button";
import { Panel, SectionTitle } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.manage.projectSettingsTitle };
}

export default async function ProjectSettingsPage({ params }: PageProps<"/projects/[slug]/manage/settings">) {
  const { slug } = await params;
  const viewer = await requireViewerPage(`/projects/${slug}/manage/settings`);
  const [{ project: p, role }, { t }] = await Promise.all([orNotFound(getProjectForManage(viewer, decodeURIComponent(slug))), getI18n()]);
  const s = t.projects.projectSettings;
  const c = t.projects.common;
  const archived = p.status === "ARCHIVED";
  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <SectionTitle>{s.opportunitiesTitle}</SectionTitle>
        <p className="text-sm text-muted">{s.opportunitiesBody}</p>
        <div className="mt-3 flex gap-2">
          <ButtonLink href={`/opportunities/new?owner=project:${p.id}`} size="sm">
            {c.publishOpportunity}
          </ButtonLink>
          <ButtonLink href="/opportunities/manage" size="sm" variant="secondary">
            {c.myOpportunities}
          </ButtonLink>
          <ButtonLink href="/applications/received" size="sm" variant="secondary">
            {c.receivedApplications}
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
            <ActionButton action={archiveProjectAction} fields={{ projectId: p.id, archived: archived ? "false" : "true" }} variant={archived ? "primary" : "danger"} confirm={archived ? undefined : s.archiveConfirm}>
              {archived ? s.restoreTitle : s.archiveTitle}
            </ActionButton>
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted">{s.ownerOnly}</p>
        )}
      </Panel>
    </div>
  );
}
