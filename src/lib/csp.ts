import { CHALLENGE_ORIGIN } from "./challenge";

/**
 * Content Security Policy. Scripts are limited to our own origin; Next.js needs inline
 * bootstrap scripts (React Server Components payload), and dev mode needs eval for HMR.
 * User content is never rendered as HTML, which is the primary XSS defence.
 *
 * With the bot challenge on, the provider's script and iframe are allowed as well. The policy is
 * the same on every page, because client-side navigation keeps the policy of the first page loaded.
 */
export function buildCsp({ dev, challenge = false }: { dev: boolean; challenge?: boolean }) {
  const extra = challenge ? ` ${CHALLENGE_ORIGIN}` : "";
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}${extra}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    // 'self' keeps what default-src allowed before the provider was added.
    ...(challenge ? [`frame-src 'self'${extra}`] : []),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
