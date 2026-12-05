/**
 * Bundles the background worker (scripts/worker.ts) into dist/worker.cjs for the Docker `worker` stage,
 * so the shipped image needs neither tsx nor the TypeScript sources.
 *
 * Usage: `npm run build:worker` (after `prisma generate`, because the generated client is bundled).
 * Run the result with: node --conditions=react-server dist/worker.cjs
 *
 * - Only this repository's code (scripts/, src/, the generated Prisma client) is bundled. npm packages stay
 *   external and load from the image's production node_modules, exactly as they do under tsx.
 * - `react-server` matches `npm run worker`: `server-only` resolves to its no-op build. The same condition
 *   must be passed to node at run time for the external packages.
 * - CommonJS, like tsx runs the script today (package.json has no "type": "module"). The generated Prisma
 *   client reads `import.meta.url`, so it is replaced with the bundle's own file URL.
 */
import { build } from "esbuild";

await build({
  entryPoints: ["scripts/worker.ts"],
  outfile: "dist/worker.cjs",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  packages: "external",
  conditions: ["react-server"],
  tsconfig: "tsconfig.json",
  banner: { js: 'var __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
  define: { "import.meta.url": "__importMetaUrl" },
  sourcemap: "linked",
  logLevel: "warning",
});
