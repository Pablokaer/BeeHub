import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import Link from "next/link";
import { FolderGit2, Plus } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { listMyProjects } from "@/server/projects";
import { listMyOrganizations } from "@/server/organizations";
import { rich } from "@/lib/i18n/text";
import { EntityLogo } from "@/components/ui/avatar";
import { ProjectCard } from "@/components/entity-cards";
import { Badge, EmptyState, PageHeader, SectionTitle } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.myProjects.metaTitle };
}

export default async function MyProjectsPage() {
  const viewer = await requireViewerPage("/my-projects");
  const [{ memberships, followed }, orgs, { t }] = await Promise.all([listMyProjects(viewer), listMyOrganizations(viewer), getI18n()]);
  const s = t.projects.myProjects;
  const c = t.projects.common;
  const { memberRole, orgType } = t.projects.labels;
  return (
    <div>
      <PageHeader
        title={s.title}
        actions={
          <>
            <ButtonLink href="/orgs/new" variant="secondary" size="sm">
              {s.newOrg}
            </ButtonLink>
            <ButtonLink href="/projects/new" size="sm">
              <Plus className="size-4" aria-hidden /> {s.newProject}
            </ButtonLink>
          </>
        }
      />
      <section className="mb-8">
        <SectionTitle>{s.partOf}</SectionTitle>
        {memberships.length === 0 ? (
          <EmptyState icon={<FolderGit2 />} title={s.emptyTitle} action={<ButtonLink href="/projects/new" size="sm">{s.create}</ButtonLink>}>
            {s.emptyBody}
          </EmptyState>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {memberships.map((m) => (
              <ProjectCard
                key={m.project.id}
                project={m.project}
                footer={
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="text-muted">
                      {m.title ? `${m.title} · ` : ""}
                      {memberRole[m.role]}
                      {m.project.status === "ARCHIVED" && ` · ${c.archived}`}
                    </span>
                    {m.role !== "MEMBER" && (
                      <Link href={`/projects/${m.project.slug}/manage`} className="link">
                        {c.manage}
                      </Link>
                    )}
                  </div>
                }
              />
            ))}
          </div>
        )}
      </section>
      <section className="mb-8">
        <SectionTitle>{s.organizations}</SectionTitle>
        {orgs.length === 0 ? (
          <p className="text-sm text-muted">
            {rich(s.noOrgs, {
              create: (
                <Link href="/orgs/new" className="link">
                  {s.createOne}
                </Link>
              ),
            })}
          </p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {orgs.map((m) => (
              <li key={m.organization.id} className="panel flex items-center gap-3 p-4">
                <EntityLogo name={m.organization.name} imageKey={m.organization.logoKey} kind="org" />
                <div className="min-w-0 flex-1">
                  <Link href={`/o/${m.organization.slug}`} className="block truncate font-medium hover:underline">
                    {m.organization.name}
                  </Link>
                  <p className="text-xs text-muted">
                    {orgType[m.organization.type]} · {memberRole[m.role]}
                  </p>
                </div>
                {m.organization.status === "ARCHIVED" && <Badge tone="warn">{c.archived}</Badge>}
                {m.role !== "MEMBER" && (
                  <Link href={`/orgs/${m.organization.slug}/manage`} className="link text-[13px]">
                    {c.manage}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {followed.length > 0 && (
        <section>
          <SectionTitle>{s.following}</SectionTitle>
          <div className="grid gap-3 md:grid-cols-2">
            {followed.map((p) => (
              <ProjectCard key={p.id} project={p} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
