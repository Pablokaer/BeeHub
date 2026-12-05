/**
 * Completes the standalone build (`output: "standalone"`) so `node .next/standalone/server.js`
 * serves the app exactly as the Docker image does. `next build` leaves out `public` and
 * `.next/static`, which a CDN would normally serve; copy them next to `server.js`.
 *
 * Usage: `npm run build && node scripts/prepare-standalone.mjs`
 */
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const standalone = path.join(root, ".next", "standalone");

if (!existsSync(path.join(standalone, "server.js"))) {
  console.error("No standalone build found at .next/standalone/server.js. Run `npm run build` first.");
  process.exit(1);
}

for (const [from, to] of [
  [path.join(root, ".next", "static"), path.join(standalone, ".next", "static")],
  [path.join(root, "public"), path.join(standalone, "public")],
]) {
  // Replace rather than merge, so assets from an earlier build never linger.
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
}
