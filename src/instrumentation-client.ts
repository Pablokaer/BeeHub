import { reportClientError } from "./lib/client-errors";

/**
 * Runs in the browser before hydration (node_modules/next/dist/docs, instrumentation-client.md).
 * Reports uncaught errors and unhandled promise rejections to the same-origin POST
 * /api/client-errors (src/lib/client-errors.ts sanitizes and rate-limits them per page load). Errors
 * from scripts of other origins (browser extensions, cross-origin "Script error.") are ignored.
 * Synchronous and dependency-free, so it costs nothing before hydration.
 */
try {
  window.addEventListener("error", (event: ErrorEvent) => {
    if (event.filename && !event.filename.startsWith(window.location.origin)) return;
    reportClientError(event.error ?? event.message, { kind: "error" });
  });
  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    reportClientError(event.reason, { kind: "unhandledrejection" });
  });
} catch {
  // Monitoring must never stop the page from loading.
}
