import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

/** Correlation fields added to every log line written inside a context. */
export type LogContext = { requestId?: string; jobId?: string; jobType?: string };

// Kept on globalThis: instrumentation, route handlers and the worker may load separate copies of
// this module, and they must all see the same store.
const globalForContext = globalThis as unknown as { __logContext?: AsyncLocalStorage<LogContext> };
const storage = (globalForContext.__logContext ??= new AsyncLocalStorage<LogContext>());

/** Runs `fn` with `fields` added to the current context (nested contexts keep the outer fields). */
export function runWithContext<T>(fields: LogContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...fields }, fn);
}

export function currentContext(): LogContext {
  return storage.getStore() ?? {};
}
