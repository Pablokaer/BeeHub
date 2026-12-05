import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { env } from "@/server/env";
import { listSitemapEntries } from "@/server/seo";

/**
 * /sitemap.xml: public, searchable entities only (src/server/seo.ts holds the rules). Built per
 * request from the database, so it is never prerendered at build time.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const base = env().APP_URL.replace(/\/$/, "");
  const entries = await listSitemapEntries();
  return entries.map((e) => ({ url: `${base}${e.path === "/" ? "" : e.path}`, ...(e.lastModified ? { lastModified: e.lastModified } : {}) }));
}
