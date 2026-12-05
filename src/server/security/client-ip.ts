import "server-only";

/**
 * Client address from X-Forwarded-For, trusting only the `trustedHops` proxies in front of
 * the app: each one appends the address it received the request from, so the client is the
 * entry `trustedHops` positions from the right. Anything further left is client-supplied.
 * With no trusted proxy the header is ignored (Next.js keeps a client-sent value as is) and
 * the address is unknown.
 */
export function clientIpFrom(forwardedFor: string | null, trustedHops: number): string | undefined {
  if (trustedHops < 1 || !forwardedFor) return undefined;
  const hops = forwardedFor.split(",").map((h) => h.trim()).filter(Boolean);
  // A shorter chain was built entirely by trusted proxies, so its first entry is still trusted.
  const ip = hops[Math.max(0, hops.length - trustedHops)];
  return ip ? ip.slice(0, 64) : undefined;
}
