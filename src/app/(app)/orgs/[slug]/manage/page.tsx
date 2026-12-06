import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { orNotFound } from "@/server/page-utils";
import { requireViewerPage } from "@/server/auth/viewer";
import { getOrganizationForManage } from "@/server/organizations";
import { updateOrganizationAction } from "@/app/actions/teams";
import { OrgForm } from "../../org-form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.manage.orgTitle };
}

export default async function ManageOrgPage({ params }: PageProps<"/orgs/[slug]/manage">) {
  const { slug } = await params;
  const viewer = await requireViewerPage(`/orgs/${slug}/manage`);
  const [{ org, role }, { t }] = await Promise.all([orNotFound(getOrganizationForManage(viewer, decodeURIComponent(slug))), getI18n()]);
  return (
    <OrgForm
      action={updateOrganizationAction}
      submitLabel={t.projects.common.saveChanges}
      t={{ orgForm: t.projects.orgForm, common: t.projects.common, labels: { orgType: t.projects.labels.orgType, orgSize: t.projects.labels.orgSize } }}
      canChangeSlug={role === "OWNER"}
      values={{ id: org.id, name: org.name, slug: org.slug, type: org.type, tagline: org.tagline, description: org.description, industry: org.industry, website: org.website, location: org.location, size: org.size, logoKey: org.logoKey, coverKey: org.coverKey, tags: org.tags.map((t) => t.tag.name) }}
    />
  );
}
