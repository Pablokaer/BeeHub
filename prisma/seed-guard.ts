/**
 * Refuses the demo seed (prisma/seed.ts) anywhere but a local development database. The seed creates
 * an ADMIN with the publicly documented demo password and clears every rate limit, so it must never
 * reach a real deployment. To create the first admin of a real deployment, use
 * `npm run admin:bootstrap -- <email>` (docs/PRODUCTION.md, "First admin").
 *
 * - DATABASE_URL must point at this machine (localhost, 127.x.x.x or ::1); anything else is refused.
 * - NODE_ENV=production is refused too, unless ALLOW_DEMO_SEED=1 (still on a local database only).
 */
const LOCAL_HOSTS = new Set(["localhost", "::1", "[::1]"]);

export function isLocalDatabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return LOCAL_HOSTS.has(host) || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** Why the demo seed must not run with this environment, or null when it may. */
export function demoSeedRefusal(env: Record<string, string | undefined>): string | null {
  if (!isLocalDatabaseUrl(env.DATABASE_URL)) {
    return "Refusing to seed demo data: DATABASE_URL does not point at a local database (localhost, 127.0.0.1 or ::1).";
  }
  if (env.NODE_ENV === "production" && env.ALLOW_DEMO_SEED !== "1") {
    return "Refusing to seed demo data with NODE_ENV=production. Set ALLOW_DEMO_SEED=1 to seed a local database anyway.";
  }
  return null;
}
