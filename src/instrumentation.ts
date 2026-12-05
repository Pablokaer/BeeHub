import type { Instrumentation } from "next";
import { otelEnabled } from "@/lib/otel";

/**
 * Runs once when a Next.js server starts, before it serves requests (see node_modules/next/dist/docs, instrumentation.md).
 *
 * `register` first validates the environment in production: a misconfigured deployment (missing SMTP,
 * placeholder secrets, http APP_URL) exits on boot instead of failing on its first request. The worker
 * validates on import of the database client; development reports configuration errors on the first
 * request instead, without stopping `next dev`. It then installs graceful shutdown: readiness
 * (/api/health/ready, /api/health) answers 503 while draining, then the database pool closes. It then
 * installs the error reporter chosen by ERROR_REPORTER (default `otel`: an `error.reported` log line,
 * an exception on the active span and a counter; `none` turns it off; src/server/observability/reporters.ts
 * and docs/OBSERVABILITY.md show how to add a tracker such as Sentry). Last, it
 * starts OpenTelemetry tracing (`@vercel/otel`, which picks up Next.js's own spans for routes, renders and
 * fetches) when OTEL_EXPORTER_OTLP_ENDPOINT is set; the exporter reads the standard OTEL_* variables
 * (protocol, headers, service name, sampler). Loaded lazily, so nothing of the SDK runs when it is off.
 *
 * `onRequestError` reports what Next.js caught itself (renders, route handlers, actions). Browser
 * errors arrive through src/instrumentation-client.ts and POST /api/client-errors.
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
  const { installErrorReporter } = await import("./server/observability/reporters");
  await installErrorReporter();
  if (!otelEnabled()) return;
  const { registerOTel } = await import("@vercel/otel");
  registerOTel({ serviceName: process.env.OTEL_SERVICE_NAME || "beehub" });
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { captureRequestError } = await import("./server/observability/request-error");
  await captureRequestError(err, request, context);
};
