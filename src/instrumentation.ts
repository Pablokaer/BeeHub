import type { Instrumentation } from "next";
import { otelEnabled } from "@/lib/otel";

/**
 * Runs once when a Next.js server starts, before it serves requests (see node_modules/next/dist/docs, instrumentation.md).
 *
 * `register` first validates the environment in production: a misconfigured deployment (missing SMTP,
 * placeholder secrets, http APP_URL) exits on boot instead of failing on its first request. The worker
 * validates on import of the database client; development reports configuration errors on the first
 * request instead, without stopping `next dev`. It then installs graceful shutdown: readiness
 * (/api/health/ready, /api/health) answers 503 while draining, then the database pool closes. Last, it
 * starts OpenTelemetry tracing (`@vercel/otel`, which picks up Next.js's own spans for routes, renders and
 * fetches) when OTEL_EXPORTER_OTLP_ENDPOINT is set; the exporter reads the standard OTEL_* variables
 * (protocol, headers, service name, sampler). Loaded lazily, so nothing of the SDK runs when it is off.
 * To send errors to a tracker, install an adapter here with `setErrorReporter`
 * (src/server/observability/reporter.ts); see docs/OBSERVABILITY.md.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NODE_ENV === "production") {
    const { env } = await import("./server/env");
    try {
      env();
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  }
  const { installServerShutdown } = await import("./server/shutdown");
  installServerShutdown();
  if (!otelEnabled()) return;
  const { registerOTel } = await import("@vercel/otel");
  registerOTel({ serviceName: process.env.OTEL_SERVICE_NAME || "beehub" });
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { captureRequestError } = await import("./server/observability/request-error");
  await captureRequestError(err, request, context);
};
