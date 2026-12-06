import { connection } from "next/server";
import { getPublicProjectCard } from "@/server/seo";
import { getAnonymousLocale, messagesFor } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { shareCardContentType, shareCardImage, shareCardSize } from "@/components/og/share-card";

export const alt = "Project on BeeHub";
export const size = shareCardSize;
export const contentType = shareCardContentType;

/** Share image for /p/[slug]: name, summary and stage of a public project; the site card otherwise. In the fetcher's language (I18N-07). */
export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  await connection();
  const { slug } = await params;
  const [p, locale] = await Promise.all([getPublicProjectCard(decodeURIComponent(slug)), getAnonymousLocale()]);
  const { labels, shareCard: s } = messagesFor(locale).projects;
  return shareCardImage(
    p && {
      eyebrow: p.organization
        ? fill(s.projectOf, { category: labels.projectCategory[p.category], organization: p.organization.name })
        : fill(s.project, { category: labels.projectCategory[p.category] }),
      title: p.name,
      subtitle: p.summary,
      badges: [labels.projectStage[p.stage]],
    },
    locale,
  );
}
