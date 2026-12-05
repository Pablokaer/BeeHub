import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { env } from "@/server/env";
import { siteIndexable } from "@/server/seo";
import { ROBOTS_DISALLOW } from "@/lib/seo";

/**
 * /robots.txt. Read per request, not prerendered: one image serves staging (SITE_INDEXABLE=false,
 * everything disallowed) and production, each with its own APP_URL.
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection();
  if (!siteIndexable()) return { rules: { userAgent: "*", disallow: "/" } };
  const base = env().APP_URL.replace(/\/$/, "");
  return {
    rules: { userAgent: "*", allow: "/", disallow: ROBOTS_DISALLOW },
    sitemap: `${base}/sitemap.xml`,
  };
}
