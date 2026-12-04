import { connection } from "next/server";

/**
 * Renders nothing, but waits for the request, so every page has at least one dynamic hole.
 *
 * Why: under the nonce-based CSP (`src/lib/csp.ts`), a page that Cache Components prerenders
 * completely at build time is stored with its inline RSC payload scripts, and those can't
 * carry the per-request nonce, so the browser would block them and the page would never
 * hydrate. With a hole, the build stores only the static shell (no inline scripts) and Next.js
 * streams the inline scripts per request, stamped with the nonce from the proxy's CSP header.
 * The shell itself is still prerendered and served instantly. Rendered once, in the root layout.
 */
export async function RequestHole() {
  await connection();
  return null;
}
