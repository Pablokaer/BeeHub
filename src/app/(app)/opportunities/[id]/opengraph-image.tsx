import { connection } from "next/server";
import { getPublicOpportunityCard } from "@/server/seo";
import { getAnonymousLocale, messagesFor } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { shareCardContentType, shareCardImage, shareCardSize } from "@/components/og/share-card";

export const alt = "Opportunity on BeeHub";
export const size = shareCardSize;
export const contentType = shareCardContentType;

/** Share image for /opportunities/[id]: a publicly listed opportunity; the site card otherwise. In the fetcher's language (I18N-07). */
export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  const [o, locale] = await Promise.all([getPublicOpportunityCard(id), getAnonymousLocale()]);
  const { labels, shareCard: s } = messagesFor(locale).projects;
  const owner = o?.project?.name ?? o?.organization?.name;
  return shareCardImage(
    o && {
      eyebrow: owner ? fill(s.opportunityOf, { owner }) : s.opportunity,
      title: o.title,
      badges: [labels.collaboration[o.collaborationType], `${labels.workMode[o.workMode]}${o.location ? ` · ${o.location}` : ""}`, ...(o.isPaid ? [s.paid] : [])],
    },
    locale,
  );
}
