import "server-only";
import { REDACT_MAX_INPUT } from "../security/redact";
import { scrubText } from "../security/log-redact";
import { currentContext } from "./context";
import { errorsTotal } from "./metrics";

/** Where an unhandled error was caught. */
export type ErrorSource = "api" | "action" | "render" | "job" | "scheduler" | "worker" | "client";

/**
 * What a reporter receives: already scrubbed. The message and stack go through the log scrubber
 * (`scrubText`, OPS-04: URLs, addresses, token/code/key parameters, bearer tokens, JWTs and public IPs
 * stripped), tags are short primitives, and no request body, cookie, header or user data is included.
 */
export type ErrorReport = {
  source: ErrorSource;
  /** The log event of the same failure (e.g. `api.unhandled`, `job.dead`). */
  event: string;
  error: { name: string; message: string; stack?: string; digest?: string };
  requestId?: string;
  jobId?: string;
  /** The build that failed (`APP_RELEASE`, e.g. the git SHA), when the deployment sets it. */
  release?: string;
  tags: Record<string, string | number | boolean>;
};

/**
 * An error tracker adapter (the built-in log/OpenTelemetry one, Sentry, a webhook...). Called for
 * every unhandled error. It should queue and return quickly: request handlers await it.
 */
export type ErrorReporter = { report(report: ErrorReport): void | Promise<void> };

/** The default until an adapter is installed (src/server/observability/reporters.ts): drops the report. */
export const noopReporter: ErrorReporter = { report: () => undefined };

const globalForReporter = globalThis as unknown as { __errorReporter?: ErrorReporter };

/**
 * Installs the error tracker (null restores the default no-op). `installErrorReporter`
 * (reporters.ts) calls it from `register()` in src/instrumentation.ts and at the top of scripts/worker.ts.
 */
export function setErrorReporter(reporter: ErrorReporter | null) {
  globalForReporter.__errorReporter = reporter ?? noopReporter;
}

const scrub = (text: string, max: number) => scrubText(text.slice(0, REDACT_MAX_INPUT)).slice(0, max);

/** `APP_RELEASE` when it looks like a version or commit id; anything else is ignored. */
export function currentRelease(value = process.env.APP_RELEASE): string | undefined {
  const v = value?.trim();
  return v && /^[A-Za-z0-9._+-]{1,64}$/.test(v) ? v : undefined;
}

export function scrubError(err: unknown): ErrorReport["error"] {
  const e = err instanceof Error ? err : null;
  const digest = typeof err === "object" && err !== null && "digest" in err ? String(err.digest) : undefined;
  return {
    name: e?.name ?? "NonError",
    message: scrub(e ? e.message : String(err), 1000),
    ...(e?.stack ? { stack: scrub(e.stack, REDACT_MAX_INPUT) } : {}),
    ...(digest ? { digest: digest.slice(0, 100) } : {}),
  };
}

/**
 * Counts the error (`beehub_errors_total`) and hands it, scrubbed, to the installed reporter, with the
 * request or job id of the current context. Never throws, and never rejects: a broken tracker must
 * not turn a handled failure into a crash.
 */
export async function reportError(err: unknown, info: { source: ErrorSource; event: string; tags?: Record<string, unknown> }) {
  try {
    errorsTotal.inc({ source: info.source });
    const ctx = currentContext();
    const release = currentRelease();
    const tags: ErrorReport["tags"] = {};
    for (const [k, v] of Object.entries(info.tags ?? {})) {
      if (typeof v === "number" || typeof v === "boolean") tags[k] = v;
      else if (typeof v === "string") tags[k] = scrub(v, 200);
    }
    const report: ErrorReport = {
      source: info.source,
      event: info.event,
      error: scrubError(err),
      ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
      ...(ctx.jobId ? { jobId: ctx.jobId } : {}),
      ...(release ? { release } : {}),
      tags,
    };
    await (globalForReporter.__errorReporter ?? noopReporter).report(report);
  } catch {
    // The failure itself is already logged by the caller.
  }
}
