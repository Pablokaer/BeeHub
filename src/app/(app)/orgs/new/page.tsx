import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { requireViewerPage } from "@/server/auth/viewer";
import { createOrganizationAction } from "@/app/actions/teams";
import { PageHeader } from "@/components/ui/misc";
import { FormAlert } from "@/components/ui/form";
import { OrgForm } from "../org-form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.newOrg.metaTitle };
}

export default async function NewOrgPage() {
  const [viewer, { t }] = await Promise.all([requireViewerPage("/orgs/new"), getI18n()]);
  const n = t.projects.newOrg;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={n.title} description={n.description} />
      {!viewer.emailVerified && <FormAlert kind="info">{n.confirmEmail}</FormAlert>}
      <OrgForm action={createOrganizationAction} submitLabel={n.submit} t={{ orgForm: t.projects.orgForm, common: t.projects.common, labels: { orgType: t.projects.labels.orgType, orgSize: t.projects.labels.orgSize } }} />
    </div>
  );
}
