/** Runs once when a Next.js server starts, before it serves requests (see node_modules/next/dist/docs, instrumentation.md). */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Validating the environment here makes a misconfigured production deployment (missing SMTP, placeholder
  // secrets, http APP_URL) exit on boot instead of failing on its first request. The worker validates on
  // import of the database client. Development reports configuration errors on the first request instead,
  // without stopping `next dev`.
  if (process.env.NODE_ENV === "production") {
    const { env } = await import("./server/env");
    try {
      env();
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  }
  // Graceful shutdown: readiness (/api/health/ready, /api/health) answers 503 while draining, then close the database pool.
  const { installServerShutdown } = await import("./server/shutdown");
  installServerShutdown();
}
