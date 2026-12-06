import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { requireViewerPage } from "@/server/auth/viewer";
import { listPublishIdentities } from "@/server/authz";
import { PageHeader } from "@/components/ui/misc";
import { FormAlert } from "@/components/ui/form";
import { createProjectAction } from "@/app/actions/teams";
import { ProjectForm } from "../project-form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.newProject.metaTitle };
}

export default async function NewProjectPage({ searchParams }: PageProps<"/projects/new">) {
  const { org } = await searchParams;
  const viewer = await requireViewerPage("/projects/new");
  const [{ orgs }, { t }] = await Promise.all([listPublishIdentities(viewer.id), getI18n()]);
  const n = t.projects.newProject;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={n.title} description={n.description} />
      {!viewer.emailVerified && <FormAlert kind="info">{n.confirmEmail}</FormAlert>}
      <ProjectForm
        action={createProjectAction}
        orgs={orgs.map((o) => ({ id: o.id, name: o.name }))}
        submitLabel={n.submit}
        t={{ projectForm: t.projects.projectForm, common: t.projects.common, labels: t.projects.labels }}
        values={
          typeof org === "string" && orgs.some((o) => o.id === org)
            ? { name: "", slug: "", summary: "", description: null, goals: null, needs: null, category: "WEB", stage: "IDEA", visibility: "PUBLIC", websiteUrl: null, repoUrl: null, isOpenSource: false, acceptsBeginners: false, organizationId: org, logoKey: null, coverKey: null, tech: [], topics: [] }
            : undefined
        }
      />
    </div>
  );
}
