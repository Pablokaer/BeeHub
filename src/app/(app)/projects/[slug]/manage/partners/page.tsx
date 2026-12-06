import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import Link from "next/link";
import { fill } from "@/lib/i18n/text";
import { orNotFound } from "@/server/page-utils";
import { requireViewerPage } from "@/server/auth/viewer";
import { getProjectForManage, suggestComplementaryProjects } from "@/server/projects";
import { partnershipsFor } from "@/server/partnerships";
import { hasRank } from "@/server/authz";
import { PartnershipManager } from "@/components/partnership-manager";
import { EntityLogo } from "@/components/ui/avatar";
import { Panel, SectionTitle } from "@/components/ui/misc";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.manage.partners };
}

export default async function ProjectPartnersPage({ params }: PageProps<"/projects/[slug]/manage/partners">) {
  const { slug } = await params;
  const viewer = await requireViewerPage(`/projects/${slug}/manage/partners`);
  const { project: p, role } = await orNotFound(getProjectForManage(viewer, decodeURIComponent(slug)));
  const [rows, suggestions, { t }] = await Promise.all([partnershipsFor({ projectId: p.id }, ["PENDING", "ACTIVE"]), suggestComplementaryProjects(p.id), getI18n()]);
  const s = t.projects.partners;
  return (
    <div className="flex flex-col gap-4">
      <PartnershipManager rows={rows} canManage={hasRank(role, "ADMIN")} />
      <Panel>
        <SectionTitle>{s.complementary}</SectionTitle>
        {suggestions.length === 0 ? (
          <p className="text-sm text-muted">{s.complementaryEmpty}</p>
        ) : (
          <ul className="divide-y divide-line">
            {suggestions.map((sg) => (
              <li key={sg.project.id} className="flex items-center gap-3 py-3">
                <EntityLogo name={sg.project.name} imageKey={sg.project.logoKey} kind="project" size="sm" />
                <div className="min-w-0 flex-1">
                  <Link href={`/p/${sg.project.slug}`} className="text-sm font-medium hover:underline">
                    {sg.project.name}
                  </Link>
                  <p className="text-xs text-muted">{fill(s.covers, { list: sg.covers.join(", ") })}</p>
                </div>
                <Link href={`/p/${sg.project.slug}`} className="link text-[13px]">
                  {s.viewAndPropose}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
