import type { Metadata } from "next";
import { siteConfig } from "@/lib/constants";

/**
 * Search-engine metadata shared by robots.ts, sitemap.ts and the entity pages (LAUNCH-14).
 *
 * Entity pages describe themselves with `entityMetadata`; whether a page may be indexed is the
 * page's call, from main's visibility rules as an anonymous crawler sees them.
 */

/**
 * Paths crawlers must not visit: member-only areas, account flows that carry tokens, the API
 * and the dev tools. Pages behind a sign-in redirect would only index the login form.
 */
export const ROBOTS_DISALLOW = [
  "/api/",
  "/settings",
  "/messages",
  "/moderation",
  "/dev",
  "/notifications",
  "/feed",
  "/network",
  "/saved",
  "/applications",
  "/my-projects",
  "/analytics",
  "/profile/edit",
  "/projects/new",
  "/orgs/new",
  "/opportunities/new",
  "/opportunities/manage",
  "/reset-password",
  "/verify-email",
  "/confirm-email-change",
  "/revert-email-change",
  "/restore-account",
];

/** The `robots` metadata of a page that must stay out of search results. */
export const NOINDEX: NonNullable<Metadata["robots"]> = { index: false, follow: false };

/** Collapses whitespace and cuts plain text to a meta description (~160 characters, on a word boundary). */
export function excerpt(text: string | null | undefined, max = 160): string | undefined {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return undefined;
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}

export type EntitySeo = {
  /** Page title (the root layout appends the site name). */
  title: string;
  description?: string | undefined;
  /** Site-relative canonical path, e.g. `/p/study-ai`; resolved against `metadataBase`. */
  path: string;
  /** False for anything an anonymous visitor can't see, or that opted out of search. */
  indexable: boolean;
  /**
   * Share image. Leave it out where the segment has its own `opengraph-image` file (that file
   * then fills `og:image`); otherwise the site-wide card is used.
   */
  image?: "site" | "segment" | undefined;
  openGraphType?: "website" | "profile" | "article" | undefined;
};

/** The site-wide share card (`src/app/opengraph-image.png`). */
const SITE_IMAGE = { url: "/opengraph-image.png", width: 1200, height: 630, alt: siteConfig.name };

/**
 * Description, canonical URL, Open Graph and Twitter tags, and robots for an entity page.
 *
 * A page's `openGraph` and `twitter` replace the root layout's wholesale, so the site name, card
 * type and (unless the segment has its own image file) the site image are repeated here.
 */
export function entityMetadata(seo: EntitySeo): Metadata {
  const description = seo.description ?? siteConfig.description;
  const ownImage = seo.image === "segment";
  return {
    title: seo.title,
    description,
    alternates: { canonical: seo.path },
    openGraph: {
      type: seo.openGraphType ?? "website",
      siteName: siteConfig.name,
      title: seo.title,
      description,
      url: seo.path,
      // No `images` key at all when the segment's opengraph-image file should fill it in.
      ...(ownImage ? {} : { images: [SITE_IMAGE] }),
    },
    // Twitter inherits the Open Graph image when it sets none of its own.
    twitter: { card: "summary_large_image", title: seo.title, description },
    ...(seo.indexable ? {} : { robots: NOINDEX }),
  };
}
