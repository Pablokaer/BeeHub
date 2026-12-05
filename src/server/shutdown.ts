/**
 * Graceful shutdown for the Next.js server (installed by src/instrumentation.ts).
 *
 * On SIGTERM or SIGINT the Next server itself stops accepting connections and waits for in-flight
 * requests and pending `after()` callbacks, then calls `process.exit`. This module adds what Next
 * does not: the readiness probe (`/api/health/ready`, alias `/api/health`) answers 503 while the server drains (so load balancers stop routing to
 * it), and the hooks registered with `onShutdown` (the database pool's `$disconnect`) run after the
 * drain and before the process exits, bounded by a timeout. The worker (scripts/worker.ts) drains
 * its own batch and disconnects itself.
 *
 * No `server-only` import: instrumentation loads it outside the React server layer. State lives on
 * `globalThis` because the server bundles each get their own copy of this module.
 */

type Hook = () => unknown;

type ShutdownState = {
  hooks: Set<Hook>;
  stopping: boolean;
  installed: WeakSet<NodeJS.Process>;
};

const g = globalThis as unknown as { __beehubShutdown?: ShutdownState };
const state: ShutdownState = (g.__beehubShutdown ??= { hooks: new Set(), stopping: false, installed: new WeakSet() });

/** How long the shutdown hooks may take once requests have drained. */
export const SHUTDOWN_HOOKS_TIMEOUT_MS = 5_000;

const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

/** Registers work to run once in-flight requests have drained. Returns a function that unregisters it. */
export function onShutdown(hook: Hook): () => void {
  state.hooks.add(hook);
  return () => state.hooks.delete(hook);
}

/** True once a shutdown signal arrived: the process is draining and should get no new work. */
export function isShuttingDown(): boolean {
  return state.stopping;
}

/** Marks the process as draining (what a SIGTERM does). */
export function beginShutdown(): void {
  state.stopping = true;
}

/**
 * Runs every registered hook at once and waits for them, at most `timeoutMs`. A failing hook is
 * logged and does not stop the others. Each hook runs once.
 */
export async function runShutdownHooks(timeoutMs = SHUTDOWN_HOOKS_TIMEOUT_MS): Promise<{ timedOut: boolean }> {
  const hooks = [...state.hooks];
  state.hooks.clear();
  const all = Promise.allSettled(hooks.map(async (hook) => hook())).then((results) => {
    for (const r of results) {
      if (r.status === "rejected") log("error", "shutdown.hook_failed", { error: errorName(r.reason) });
    }
    return { timedOut: false };
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ timedOut: boolean }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
    timer.unref?.();
  });
  const result = await Promise.race([all, timeout]);
  clearTimeout(timer);
  if (result.timedOut) log("error", "shutdown.hooks_timed_out", { timeoutMs });
  return result;
}

/**
 * Installs the Next.js server's shutdown handling (once per process).
 *
 * Next registers its own SIGTERM/SIGINT handler that drains and then calls `process.exit`; there is
 * no public hook after the drain, so the exit is wrapped: once a signal has arrived, the exit Next
 * asks for waits for `runShutdownHooks` first. With `NEXT_MANUAL_SIG_HANDLE` set Next leaves the
 * signals alone, so this handler exits by itself after the hooks (there is then no request drain).
 */
export function installServerShutdown(proc: NodeJS.Process = process): void {
  if (state.installed.has(proc)) return;
  state.installed.add(proc);

  const realExit = proc.exit.bind(proc);
  let exiting = false;
  const exitAfterHooks = (code: number | string | null | undefined) => {
    if (exiting) return;
    exiting = true;
    void runShutdownHooks().finally(() => {
      log("info", "shutdown.complete", { code: code ?? 0 });
      realExit(code ?? undefined);
    });
  };

  proc.exit = ((code?: number | string | null) => {
    if (!state.stopping) return realExit(code ?? undefined);
    exitAfterHooks(code);
  }) as NodeJS.Process["exit"];

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    proc.on(signal, () => {
      if (state.stopping) return;
      beginShutdown();
      log("info", "shutdown.draining", { signal });
      if (proc.env.NEXT_MANUAL_SIG_HANDLE) exitAfterHooks(SIGNAL_EXIT_CODES[signal]);
    });
  }
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : "UnknownError";
}

/** Same JSON-lines shape as src/server/logger.ts, which is server-only and so not importable here. */
function log(level: "info" | "error", event: string, fields: Record<string, unknown>) {
  if (level === "info" && ["warn", "error"].includes(process.env.LOG_LEVEL ?? "")) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
  if (level === "error") console.error(line);
  else console.log(line);
}
