import { connection } from "next/server";
import { getPublicProjectCard } from "@/server/seo";
import { projectCategoryLabels, projectStageLabels } from "@/lib/constants";
import { shareCardContentType, shareCardImage, shareCardSize } from "@/components/og/share-card";

export const alt = "Project on BeeHub";
export const size = shareCardSize;
export const contentType = shareCardContentType;

/** Share image for /p/[slug]: name, summary and stage of a public project; the site card otherwise. */
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  await connection();
  const { slug } = await params;
  const p = await getPublicProjectCard(decodeURIComponent(slug));
  return shareCardImage(
    p && {
      eyebrow: `Project · ${projectCategoryLabels[p.category]}${p.organization ? ` · ${p.organization.name}` : ""}`,
      title: p.name,
      subtitle: p.summary,
      badges: [projectStageLabels[p.stage]],
    },
  );
}
