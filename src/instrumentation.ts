import type { Instrumentation } from "next";
import { otelEnabled } from "@/lib/otel";

/**
 * Observability hooks (Next.js instrumentation).
 *
 * `register` starts OpenTelemetry tracing (`@vercel/otel`, which picks up Next.js's own spans for
 * routes, renders and fetches) when OTEL_EXPORTER_OTLP_ENDPOINT is set; the exporter reads the
 * standard OTEL_* variables (protocol, headers, service name, sampler). Loaded lazily, so nothing
 * of the SDK runs when it is off. To send errors to a tracker, install an adapter here with
 * `setErrorReporter` (src/server/observability/reporter.ts); see docs/OBSERVABILITY.md.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !otelEnabled()) return;
  const { registerOTel } = await import("@vercel/otel");
  registerOTel({ serviceName: process.env.OTEL_SERVICE_NAME || "beehub" });
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { captureRequestError } = await import("./server/observability/request-error");
  await captureRequestError(err, request, context);
};
