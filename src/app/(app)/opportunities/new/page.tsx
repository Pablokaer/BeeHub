import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { requireViewerPage } from "@/server/auth/viewer";
import { listPublishIdentities } from "@/server/authz";
import { createOpportunityAction } from "@/app/actions/opportunities";
import { PageHeader } from "@/components/ui/misc";
import { FormAlert } from "@/components/ui/form";
import { fill } from "@/lib/i18n/text";
import { OpportunityForm } from "../opportunity-form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.newOpportunity.title };
}

export default async function NewOpportunityPage({ searchParams }: PageProps<"/opportunities/new">) {
  const { owner } = await searchParams;
  const viewer = await requireViewerPage("/opportunities/new");
  const [ids, { t }] = await Promise.all([listPublishIdentities(viewer.id), getI18n()]);
  const n = t.projects.newOpportunity;
  const owners = [
    ...ids.projects.map((p) => ({ value: `project:${p.id}`, label: fill(n.ownerProject, { name: p.name }) })),
    ...ids.orgs.map((o) => ({ value: `org:${o.id}`, label: fill(n.ownerOrg, { name: o.name }) })),
    { value: "user", label: fill(n.ownerMe, { name: viewer.displayName }) },
  ];
  const preselected = typeof owner === "string" && owners.some((o) => o.value === owner) ? owner : (owners[0]?.value ?? "user");
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={n.title} description={n.description} />
      {!viewer.emailVerified && <FormAlert kind="info">{n.confirmEmail}</FormAlert>}
      <OpportunityForm
        action={createOpportunityAction}
        owners={owners}
        t={{ opportunityForm: t.projects.opportunityForm, common: t.projects.common, labels: t.projects.labels }}
        values={{ owner: preselected, position: null, title: "", description: "", category: "ENGINEERING", collaborationType: "VOLUNTEER", workMode: "REMOTE", location: null, experienceLevel: null, duration: null, commitment: null, compensationType: "NONE", compensation: null, deadline: "", skills: [], topics: [] }}
      />
    </div>
  );
}
