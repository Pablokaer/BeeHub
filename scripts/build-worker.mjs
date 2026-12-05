/**
 * Bundles the background worker (scripts/worker.ts) into dist/worker.cjs for the Docker `worker` stage,
 * so the shipped image needs neither tsx nor the TypeScript sources. The one-off operator commands that
 * production needs are bundled next to it (ENTRY_POINTS) and ship in the same image:
 *   dist/admin-bootstrap.cjs        scripts/admin/bootstrap.ts, the first ADMIN of a deployment (docs/deploy/vps.md)
 *   dist/sign-out-everyone.cjs      scripts/security/sign-out-everyone.ts, incident response (docs/ops/incident-response.md)
 *   dist/reencrypt-two-factor.cjs   scripts/security/reencrypt-two-factor.ts, 2FA key rotation (docs/PRODUCTION.md)
 *
 * Usage: `npm run build:worker` (after `prisma generate`, because the generated client is bundled).
 * Run the result with: node --conditions=react-server dist/worker.cjs
 * (and: node --conditions=react-server dist/admin-bootstrap.cjs <email>, likewise for the other operator commands)
 *
 * - Only this repository's code (scripts/, src/, the generated Prisma client) is bundled. npm packages stay
 *   external and load from the image's production node_modules, exactly as they do under tsx.
 * - `react-server` matches `npm run worker`: `server-only` resolves to its no-op build. The same condition
 *   must be passed to node at run time for the external packages.
 * - CommonJS, like tsx runs the script today (package.json has no "type": "module"). The generated Prisma
 *   client reads `import.meta.url`, so it is replaced with the bundle's own file URL.
 */
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

/** dist/<out>.cjs <- source. tests/unit/build-worker.test.ts bundles each one. */
export const ENTRY_POINTS = [
  { out: "worker", in: "scripts/worker.ts" },
  { out: "admin-bootstrap", in: "scripts/admin/bootstrap.ts" },
  { out: "sign-out-everyone", in: "scripts/security/sign-out-everyone.ts" },
  { out: "reencrypt-two-factor", in: "scripts/security/reencrypt-two-factor.ts" },
];

/** esbuild options shared by every entry point (exported for tests/unit/build-worker.test.ts). */
/** @type {import("esbuild").BuildOptions} */
export const BUNDLE_OPTIONS = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  packages: "external",
  conditions: ["react-server"],
  tsconfig: "tsconfig.json",
  banner: { js: 'var __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
  define: { "import.meta.url": "__importMetaUrl" },
  logLevel: "warning",
};

// Build only when run as a script, so the test can import the configuration.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await build({
    ...BUNDLE_OPTIONS,
    entryPoints: ENTRY_POINTS,
    outdir: "dist",
    outExtension: { ".js": ".cjs" },
    sourcemap: "linked",
  });
}
