import type { NextConfig } from "next";
import { buildCsp } from "./src/lib/csp";

const isDev = process.env.NODE_ENV !== "production";

// The bot challenge is configured at run time, so the proxy (src/proxy.ts) widens this policy when it is on.
const csp = buildCsp({ dev: isDev });

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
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
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
