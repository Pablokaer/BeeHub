import { readdirSync } from "node:fs";
import path from "node:path";

/**
 * The static path segments of the app's pages, read from the app directory: every folder that is not a
 * route group `(x)`, a dynamic segment `[x]`, a private folder `_x` or a parallel-route slot `@x`, plus
 * the URLs of the file-based metadata routes (robots.ts -> robots.txt, ...). The top-level `api` and
 * `actions` folders are skipped: they hold no pages.
 *
 * next.config.ts runs this at build time and inlines the result as `BEEHUB_ROUTE_SEGMENTS`, so the list
 * never has to be kept by hand (src/server/csp-reports.ts turns every other segment into `:param`). It
 * reads the file system, so only call it from build tooling and tests, never from request code.
 */
export function staticRouteSegments(appDir: string): string[] {
  const segments = new Set<string>();
  const walk = (dir: string, top: boolean) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (top && (entry.name === "api" || entry.name === "actions")) continue;
        if (!/^[([_@]/.test(entry.name)) segments.add(entry.name.toLowerCase());
        walk(path.join(dir, entry.name), false);
      } else if (entry.isFile()) {
        const metadata = metadataRouteOf(entry.name);
        if (metadata) segments.add(metadata);
      }
    }
  };
  walk(appDir, true);
  return [...segments].sort();
}

const METADATA_FILES: Record<string, string> = {
  manifest: "manifest.webmanifest",
  robots: "robots.txt",
  sitemap: "sitemap.xml",
  "opengraph-image": "opengraph-image",
  "twitter-image": "twitter-image",
  icon: "icon",
  "apple-icon": "apple-icon",
};

/** The URL segment a metadata file is served at (sitemap.ts -> sitemap.xml), or null for any other file. */
function metadataRouteOf(file: string): string | null {
  if (file.endsWith(".alt.txt")) return null;
  const base = file.replace(/\.[^.]+$/, "");
  return METADATA_FILES[base] ?? null;
}
