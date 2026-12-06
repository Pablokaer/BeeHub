import type { Metadata } from "next";
import { getI18n } from "@/server/i18n";
import { orNotFound } from "@/server/page-utils";
import { requireViewerPage } from "@/server/auth/viewer";
import { getProjectForManage } from "@/server/projects";
import { mediaUrl } from "@/lib/media";
import { fill } from "@/lib/i18n/text";
import { addProjectImageAction, removeProjectImageAction } from "@/app/actions/teams";
import { ActionButton } from "@/components/ui/action-button";
import { EmptyState, Panel, SectionTitle } from "@/components/ui/misc";
import { GalleryUploadForm } from "@/components/gallery-upload";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.projects.manage.gallery };
}

export default async function ProjectGalleryPage({ params }: PageProps<"/projects/[slug]/manage/gallery">) {
  const { slug } = await params;
  const viewer = await requireViewerPage(`/projects/${slug}/manage/gallery`);
  const [{ project: p }, { t }] = await Promise.all([orNotFound(getProjectForManage(viewer, decodeURIComponent(slug))), getI18n()]);
  const g = t.projects.gallery;
  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <SectionTitle>{g.addImage}</SectionTitle>
        <GalleryUploadForm action={addProjectImageAction} projectId={p.id} t={g} />
      </Panel>
      <Panel>
        <SectionTitle>{fill(g.count, { count: p.images.length, max: 12 })}</SectionTitle>
        {p.images.length === 0 ? (
          <EmptyState title={g.emptyTitle}>{g.emptyBody}</EmptyState>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {p.images.map((img) => (
              <li key={img.id} className="flex flex-col gap-1.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={mediaUrl(img.key) ?? undefined} alt={img.caption ?? ""} className="aspect-video w-full rounded-md border border-line object-cover" />
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs text-muted">{img.caption ?? g.noCaption}</span>
                  <ActionButton action={removeProjectImageAction} fields={{ projectId: p.id, imageId: img.id }} variant="ghost" confirm={t.projects.common.removeConfirm}>
                    {t.projects.common.remove}
                  </ActionButton>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
