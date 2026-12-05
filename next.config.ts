import path from "node:path";
import type { NextConfig } from "next";
import { staticRouteSegments } from "./src/lib/route-segments";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Pages get a per-request, nonce-based Content Security Policy from `src/proxy.ts` (see
 * `src/lib/csp.ts`). API routes skip the proxy and get this fixed policy: they serve JSON,
 * never pages that run scripts. The avatar and media routes are left out because they set
 * their own (a header set here would take precedence over the route's).
 */
const fallbackCsp = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const securityHeaders = [
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  env: {
    // The static path segments of the pages, read from src/app at build time, so CSP reports can name the
    // route pattern of a page without ids or handles (src/server/csp-reports.ts). Not a secret.
    BEEHUB_ROUTE_SEGMENTS: staticRouteSegments(path.join(process.cwd(), "src", "app")).join(","),
  },
  // Self-contained server bundle for the Docker image (see Dockerfile).
  output: "standalone",
  // Prisma's generated client and the pg driver run only on the server.
  serverExternalPackages: ["pg", "@prisma/adapter-pg", "sharp"],
  experimental: {
    // Most pages are personalized and stream behind Suspense boundaries; only validate
    // instant navigation where a segment opts in with `export const instant = true`.
    instantInsights: { validationLevel: "manual-warning" },
    serverActions: {
      // Covers image uploads submitted through forms (validated again server-side).
      bodySizeLimit: "6mb",
    },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/api/:path((?!avatars/|media/).*)", headers: [{ key: "Content-Security-Policy", value: fallbackCsp }] },
    ];
  },
};

export default nextConfig;
