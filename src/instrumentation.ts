/**
 * Runs once when a server instance starts, before it serves requests. Validating the environment here
 * makes a misconfigured production deployment (missing SMTP, placeholder secrets, http APP_URL) exit
 * on boot instead of failing on its first request. The worker validates on import of the database client.
 */
export async function register() {
  // Development reports configuration errors on the first request instead, without stopping `next dev`.
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production") return;
  const { env } = await import("./server/env");
  try {
    env();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
