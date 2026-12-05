import path from "node:path";
import { defineConfig } from "vitest/config";
import { staticRouteSegments } from "./src/lib/route-segments";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts", "tests/authz/**/*.test.ts"],
    globalSetup: ["tests/global-setup.ts"],
    setupFiles: ["tests/setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    // Same as next.config.ts: the static route segments that CSP reports keep (src/server/csp-reports.ts).
    env: { BEEHUB_ROUTE_SEGMENTS: staticRouteSegments(path.resolve(import.meta.dirname, "src/app")).join(",") },
    hookTimeout: 120_000,
    // `npm run test:coverage` (CI) measures the server and shared library code. The thresholds sit a point
    // below the measured numbers (lines 87.5%, branches 73.2%, functions 81.6%, statements 83.1%)
    // so a regression fails CI; raise them as coverage grows.
    coverage: {
      provider: "v8",
      include: ["src/server/**/*.ts", "src/lib/**/*.ts"],
      reporter: ["text-summary", "html", "json-summary"],
      reportsDirectory: "coverage",
      thresholds: { lines: 86, branches: 72, functions: 80, statements: 82 },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      // `server-only` throws outside the React server runtime; it's a no-op in tests.
      "server-only": path.resolve(import.meta.dirname, "tests/stubs/empty.ts"),
    },
  },
});
