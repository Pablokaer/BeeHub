/** Runs once when a Next.js server starts (see node_modules/next/dist/docs, instrumentation.md). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Graceful shutdown: readiness (/api/health/ready, /api/health) answers 503 while draining, then close the database pool.
    const { installServerShutdown } = await import("./server/shutdown");
    installServerShutdown();
  }
}
