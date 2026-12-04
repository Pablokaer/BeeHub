import type { Instrumentation } from "next";
import { otelEnabled } from "@/lib/otel";

/**
 * Runs once when a Next.js server starts (see node_modules/next/dist/docs, instrumentation.md).
 *
 * `register` installs graceful shutdown: readiness (/api/health/ready, /api/health) answers 503 while
 * draining, then the database pool closes. It then starts OpenTelemetry tracing (`@vercel/otel`, which
 * picks up Next.js's own spans for routes, renders and fetches) when OTEL_EXPORTER_OTLP_ENDPOINT is set;
 * the exporter reads the standard OTEL_* variables (protocol, headers, service name, sampler). Loaded
 * lazily, so nothing of the SDK runs when it is off. To send errors to a tracker, install an adapter
 * here with `setErrorReporter` (src/server/observability/reporter.ts); see docs/OBSERVABILITY.md.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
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
