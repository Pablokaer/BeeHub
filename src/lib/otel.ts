/** OpenTelemetry tracing is opt-in: on only when an OTLP endpoint is configured and the SDK is not disabled. */
export function otelEnabled(env: Record<string, string | undefined> = process.env) {
  const endpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT;
  return Boolean(endpoint?.trim()) && env.OTEL_SDK_DISABLED?.toLowerCase() !== "true";
}
