import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ShutdownModule = typeof import("@/server/shutdown");
let shutdown: ShutdownModule;

/** A stand-in for `process`: emits signals and records the exit code Next (or the handler) asks for. */
function fakeProcess(env: Record<string, string> = {}) {
  const proc = new EventEmitter() as EventEmitter & { env: Record<string, string>; exit: (code?: number) => void; exits: (number | undefined)[] };
  proc.env = env;
  proc.exits = [];
  proc.exit = (code?: number) => void proc.exits.push(code);
  return proc as unknown as NodeJS.Process & { exits: (number | undefined)[] };
}

beforeEach(async () => {
  // The module keeps its state on globalThis (one per process); start every test from scratch.
  delete (globalThis as { __beehubShutdown?: unknown }).__beehubShutdown;
  vi.resetModules();
  shutdown = await import("@/server/shutdown");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("runShutdownHooks", () => {
  it("runs every hook once, even when one fails", async () => {
    const a = vi.fn(async () => undefined);
    const b = vi.fn(() => {
      throw new Error("boom");
    });
    shutdown.onShutdown(a);
    shutdown.onShutdown(b);
    expect(await shutdown.runShutdownHooks()).toEqual({ timedOut: false });
    await shutdown.runShutdownHooks();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("does not wait longer than the timeout", async () => {
    shutdown.onShutdown(() => new Promise(() => undefined));
    expect(await shutdown.runShutdownHooks(20)).toEqual({ timedOut: true });
  });

  it("skips unregistered hooks", async () => {
    const hook = vi.fn();
    shutdown.onShutdown(hook)();
    await shutdown.runShutdownHooks();
    expect(hook).not.toHaveBeenCalled();
  });
});

describe("installServerShutdown", () => {
  it("leaves exits outside a shutdown untouched", () => {
    const proc = fakeProcess();
    shutdown.installServerShutdown(proc);
    proc.exit(3);
    expect(proc.exits).toEqual([3]);
    expect(shutdown.isShuttingDown()).toBe(false);
  });

  it("on SIGTERM marks the process as draining and runs the hooks before Next's exit", async () => {
    const proc = fakeProcess();
    shutdown.installServerShutdown(proc);
    const order: string[] = [];
    let release!: () => void;
    shutdown.onShutdown(async () => {
      order.push("disconnect started");
      await new Promise<void>((r) => (release = r));
      order.push("disconnect done");
    });

    proc.emit("SIGTERM");
    expect(shutdown.isShuttingDown()).toBe(true);
    expect(proc.exits).toEqual([]); // Next drains requests first; nothing exits on the signal itself

    proc.exit(143); // what Next calls once requests have drained
    expect(proc.exits).toEqual([]);
    expect(order).toEqual(["disconnect started"]);
    release();
    await vi.waitFor(() => expect(proc.exits).toEqual([143]));
    expect(order).toEqual(["disconnect started", "disconnect done"]);
  });

  it("exits by itself after the hooks when Next leaves signals alone (NEXT_MANUAL_SIG_HANDLE)", async () => {
    const proc = fakeProcess({ NEXT_MANUAL_SIG_HANDLE: "true" });
    shutdown.installServerShutdown(proc);
    const hook = vi.fn();
    shutdown.onShutdown(hook);
    proc.emit("SIGINT");
    await vi.waitFor(() => expect(proc.exits).toEqual([130]));
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it("installs once per process", () => {
    const proc = fakeProcess();
    shutdown.installServerShutdown(proc);
    shutdown.installServerShutdown(proc);
    expect(proc.listenerCount("SIGTERM")).toBe(1);
  });
});
