import "server-only";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { logger } from "../logger";
import { errorReportsTotal } from "./metrics";
import { noopReporter, setErrorReporter, type ErrorReport, type ErrorReporter } from "./reporter";

/**
 * The built-in, vendor-neutral adapter (`ERROR_REPORTER=otel`, the default). For every report it
 * 1. writes one `error.reported` log line (through the logger, so redaction applies again),
 * 2. records the exception on the active OpenTelemetry span and marks the span as failed, when
 *    tracing is on (src/instrumentation.ts; a no-op otherwise),
 * 3. counts it in `beehub_error_reports_total{source,event}` (GET /api/metrics).
 * Alert on the log event or the counter; with tracing on, the failing span leads to the trace.
 */
export const otelLogReporter: ErrorReporter = {
  report(r: ErrorReport) {
    const err = Object.assign(new Error(r.error.message), { name: r.error.name, stack: r.error.stack });
    logger.error("error.reported", {
      source: r.source,
      reportedEvent: r.event,
      err,
      ...(r.error.digest ? { digest: r.error.digest } : {}),
      ...(r.requestId ? { requestId: r.requestId } : {}),
      ...(r.jobId ? { jobId: r.jobId } : {}),
      ...(r.release ? { release: r.release } : {}),
      tags: r.tags,
    });
    const span = trace.getActiveSpan();
    if (span) {
      span.recordException({ name: r.error.name, message: r.error.message, ...(r.error.stack ? { stack: r.error.stack } : {}) });
      span.setStatus({ code: SpanStatusCode.ERROR, message: r.error.name });
      span.setAttributes({ "error.source": r.source, "error.event": r.event });
    }
    errorReportsTotal.inc({ source: r.source, event: r.event });
  },
};

/**
 * Adapters selectable with `ERROR_REPORTER`. To plug in a tracker (Sentry, Bugsnag, a webhook...),
 * add an entry here; see "Plugging in an error tracker" in docs/OBSERVABILITY.md.
 */
export const ERROR_REPORTERS: Record<string, () => ErrorReporter | Promise<ErrorReporter>> = {
  otel: () => otelLogReporter,
  none: () => noopReporter,
};

/** The adapter named by `ERROR_REPORTER` (default `otel`). An unknown name logs a warning and falls back to `otel`. */
export async function createErrorReporter(name = process.env.ERROR_REPORTER): Promise<ErrorReporter> {
  const key = name?.trim().toLowerCase() || "otel";
  const factory = ERROR_REPORTERS[key];
  if (factory) return factory();
  logger.warn("error_reporter.unknown", { reporter: key.slice(0, 40), known: Object.keys(ERROR_REPORTERS) });
  return otelLogReporter;
}

/**
 * Installs the configured adapter for this process: `register()` in src/instrumentation.ts (web) and
 * the top of scripts/worker.ts (worker). A factory that fails leaves the built-in adapter in place, so
 * a broken tracker setup never stops the process from starting.
 */
export async function installErrorReporter(name = process.env.ERROR_REPORTER) {
  try {
    setErrorReporter(await createErrorReporter(name));
  } catch (err) {
    logger.error("error_reporter.install_failed", { err });
    setErrorReporter(otelLogReporter);
  }
}
