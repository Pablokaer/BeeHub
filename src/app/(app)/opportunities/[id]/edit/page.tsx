import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { orNotFound } from "@/server/page-utils";
import { requireViewerPage } from "@/server/auth/viewer";
import { getOpportunityForEdit } from "@/server/opportunities";
import { updateOpportunityAction } from "@/app/actions/opportunities";
import { toDateInput } from "@/lib/format";
import { PageHeader } from "@/components/ui/misc";
import { fill } from "@/lib/i18n/text";
import { OpportunityForm } from "../../opportunity-form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.newOpportunity.editTitle };
}

export default async function EditOpportunityPage({ params }: PageProps<"/opportunities/[id]/edit">) {
  const { id } = await params;
  const viewer = await requireViewerPage(`/opportunities/${id}/edit`);
  const [o, { t }] = await Promise.all([orNotFound(getOpportunityForEdit(viewer, id)), getI18n()]);
  const n = t.projects.newOpportunity;
  const owner = o.projectId ? `project:${o.projectId}` : o.organizationId ? `org:${o.organizationId}` : "user";
  const ownerLabel = o.project ? fill(n.ownerProject, { name: o.project.name }) : o.organization ? fill(n.ownerOrg, { name: o.organization.name }) : fill(n.ownerMe, { name: viewer.displayName });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={n.editTitle} />
      <OpportunityForm
        action={updateOpportunityAction}
        owners={[{ value: owner, label: ownerLabel }]}
        t={{ opportunityForm: t.projects.opportunityForm, common: t.projects.common, labels: t.projects.labels }}
        values={{
          id: o.id,
          owner,
          position: o.position,
          title: o.title,
          description: o.description,
          category: o.category,
          collaborationType: o.collaborationType,
          workMode: o.workMode,
          location: o.location,
          experienceLevel: o.experienceLevel,
          duration: o.duration,
          commitment: o.commitment,
          compensationType: o.compensationType,
          compensation: o.compensation,
          deadline: toDateInput(o.deadline),
          skills: o.tags.filter((t) => t.kind === "SKILL").map((t) => t.tag.name),
          topics: o.tags.filter((t) => t.kind === "TOPIC").map((t) => t.tag.name),
          status: o.status,
        }}
      />
    </div>
  );
}
