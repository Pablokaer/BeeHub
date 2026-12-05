import { connection } from "next/server";
import { getPublicOpportunityCard } from "@/server/seo";
import { collaborationLabels, workModeLabels } from "@/lib/constants";
import { shareCardContentType, shareCardImage, shareCardSize } from "@/components/og/share-card";

export const alt = "Opportunity on BeeHub";
export const size = shareCardSize;
export const contentType = shareCardContentType;

/** Share image for /opportunities/[id]: a publicly listed opportunity; the site card otherwise. */
export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  const o = await getPublicOpportunityCard(id);
  const owner = o?.project?.name ?? o?.organization?.name;
  return shareCardImage(
    o && {
      eyebrow: owner ? `Opportunity · ${owner}` : "Opportunity",
      title: o.title,
      badges: [collaborationLabels[o.collaborationType], `${workModeLabels[o.workMode]}${o.location ? ` · ${o.location}` : ""}`, ...(o.isPaid ? ["Paid"] : [])],
    },
  );
}
