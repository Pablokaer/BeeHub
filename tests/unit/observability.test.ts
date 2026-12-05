import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { NextRequest } from "next/server";
import { AsyncLocalStorage } from "node:async_hooks";
import { context as otelContext, ROOT_CONTEXT, trace, type Context, type ContextManager } from "@opentelemetry/api";
import { requestIdFrom } from "@/lib/request-id";
import type { ErrorReport } from "@/server/observability/reporter";

// The id the proxy put on the request, as next/headers would return it (null: no header).
const incoming = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/headers")>()),
  headers: async () => new Headers(incoming.id ? { "x-request-id": incoming.id } : {}),
  cookies: async () => ({ set: () => undefined }),
}));

const registerOTel = vi.hoisted(() => vi.fn());
vi.mock("@vercel/otel", () => ({ registerOTel }));

// register() also installs graceful shutdown (signal handlers, process.exit wrapper): keep it off the test process.
const installServerShutdown = vi.hoisted(() => vi.fn());
vi.mock("@/server/shutdown", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/shutdown")>()),
  installServerShutdown,
}));

const { logger } = await import("@/server/logger");
const { runWithContext } = await import("@/server/observability/context");
const { renderPrometheus, resetMetrics, counter, histogram } = await import("@/server/observability/metrics");
const { reportError, setErrorReporter } = await import("@/server/observability/reporter");
const { captureRequestError } = await import("@/server/observability/request-error");
const { handleApi } = await import("@/server/http");
const { runAction } = await import("@/server/action-utils");
const { ValidationError } = await import("@/server/errors");
const { proxy } = await import("@/proxy");
const { register } = await import("@/instrumentation");
const { otelEnabled } = await import("@/lib/otel");

const ID = "req-0123456789abcdef";

// .env.test sets LOG_LEVEL=error, so the tests log at error level.
function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  const push = (line: string) => lines.push(JSON.parse(line));
  vi.spyOn(console, "log").mockImplementation(push);
  vi.spyOn(console, "warn").mockImplementation(push);
  vi.spyOn(console, "error").mockImplementation(push);
  return lines;
}

function captureReports() {
  const reports: ErrorReport[] = [];
  setErrorReporter({ report: (r) => void reports.push(r) });
  return reports;
}

beforeEach(() => {
  incoming.id = null;
  resetMetrics();
});
afterEach(() => {
  vi.restoreAllMocks();
  setErrorReporter(null);
});

describe("request ids", () => {
  it("reuses a safe incoming id and replaces anything else", () => {
    expect(requestIdFrom(ID)).toBe(ID);
    expect(requestIdFrom("abc-1234-def:5678.x_y")).toBe("abc-1234-def:5678.x_y");
    for (const bad of [null, "", "short", "has space in it", 'quote"injected', "line\nbreak-123456", "x".repeat(129)]) {
      const id = requestIdFrom(bad);
      expect(id).not.toBe(bad);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it("the proxy sets x-request-id on the forwarded request and the response, and on auth redirects", async () => {
    const res = await proxy(new NextRequest("http://localhost/discover", { headers: { "x-request-id": ID } }));
    expect(res.headers.get("x-request-id")).toBe(ID);
    // NextResponse.next({ request: { headers } }) passes overridden request headers this way.
    expect(res.headers.get("x-middleware-request-x-request-id")).toBe(ID);

    const fresh = await proxy(new NextRequest("http://localhost/discover"));
    expect(fresh.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);

    const redirect = await proxy(new NextRequest("http://localhost/feed"));
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("adds the context's ids to every log line; explicit fields win", async () => {
    const lines = captureLogs();
    logger.error("outside");
    await runWithContext({ requestId: ID }, async () => {
      await Promise.resolve();
      logger.error("inside");
      await runWithContext({ jobId: "job1", jobType: "send-email" }, async () => logger.error("nested"));
      logger.error("explicit", { requestId: "other" });
    });
    expect(lines.map((l) => [l.event, l.requestId, l.jobId])).toEqual([
      ["outside", undefined, undefined],
      ["inside", ID, undefined],
      ["nested", ID, "job1"],
      ["explicit", "other", undefined],
    ]);
  });
});

describe("handleApi and runAction", () => {
  it("handleApi logs with the request id, echoes it, counts the call and reports unhandled errors", async () => {
    incoming.id = ID;
    const lines = captureLogs();
    const reports = captureReports();
    const ok = await handleApi(async () => {
      logger.error("handler.ran");
      return Response.json({ ok: true });
    });
    expect(ok.headers.get("x-request-id")).toBe(ID);
    expect(lines.find((l) => l.event === "handler.ran")?.requestId).toBe(ID);

    const invalid = await handleApi(async () => {
      throw new ValidationError("Bad input.");
    });
    expect(invalid.status).toBe(422);
    expect(reports).toHaveLength(0); // domain errors are not reported

    const failed = await handleApi(async () => {
      throw new Error("db exploded for a@b.co at postgres://u:p@h/db");
    });
    expect(failed.status).toBe(500);
    expect(failed.headers.get("x-request-id")).toBe(ID);
    expect(lines.find((l) => l.event === "api.unhandled")?.requestId).toBe(ID);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ source: "api", event: "api.unhandled", requestId: ID, error: { name: "Error", message: "db exploded for [address] at [url]" } });

    const text = renderPrometheus();
    expect(text).toContain('beehub_requests_total{kind="api",outcome="ok"} 1');
    expect(text).toContain('beehub_requests_total{kind="api",outcome="client_error"} 1');
    expect(text).toContain('beehub_requests_total{kind="api",outcome="server_error"} 1');
    expect(text).toContain('beehub_request_duration_seconds_count{kind="api"} 3');
    expect(text).toContain('beehub_errors_total{source="api"} 1');
  });

  it("handleApi generates an id when the request has none", async () => {
    const res = await handleApi(async () => Response.json({}));
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("runAction runs in the proxy's request context and reports unhandled errors", async () => {
    incoming.id = ID;
    const lines = captureLogs();
    const reports = captureReports();
    expect(await runAction(async () => logger.error("action.ran"))).toMatchObject({ ok: true });
    expect(lines.find((l) => l.event === "action.ran")?.requestId).toBe(ID);
    expect(await runAction(async () => Promise.reject(new Error("boom")))).toMatchObject({ ok: false });
    expect(reports).toMatchObject([{ source: "action", event: "action.unhandled", requestId: ID }]);
    expect(renderPrometheus()).toContain('beehub_requests_total{kind="action",outcome="server_error"} 1');
  });
});

describe("error reporter", () => {
  it("is a no-op by default and never throws, even when the reporter does", async () => {
    await expect(reportError(new Error("x"), { source: "job", event: "job.failed" })).resolves.toBeUndefined();
    setErrorReporter({
      report: () => {
        throw new Error("tracker down");
      },
    });
    await expect(reportError(new Error("x"), { source: "job", event: "job.failed" })).resolves.toBeUndefined();
    expect(renderPrometheus()).toContain('beehub_errors_total{source="job"} 2');
  });

  it("scrubs the message, stack and tags and keeps only primitive tags", async () => {
    const reports = captureReports();
    const err = new Error("reset link https://beehub.app/reset?token=abc sent to someone@example.com");
    await reportError(err, { source: "worker", event: "worker.crashed", tags: { url: "see https://x.io/a", n: 3, ok: true, obj: { secret: 1 }, long: "y".repeat(500) } });
    const r = reports[0]!;
    expect(r.error.message).toBe("reset link [url] sent to [address]");
    expect(r.error.stack).not.toContain("someone@example.com");
    expect(r.error.stack).not.toContain("token=abc");
    expect(r.tags).toEqual({ url: "see [url]", n: 3, ok: true, long: "y".repeat(200) });
    await reportError("plain string", { source: "worker", event: "x" });
    expect(reports[1]!.error).toEqual({ name: "NonError", message: "plain string" });
  });

  it("onRequestError logs the path without its query and reports only the route pattern", async () => {
    const lines = captureLogs();
    const reports = captureReports();
    const err = Object.assign(new Error("render failed"), { digest: "123456" });
    await captureRequestError(
      err,
      { path: "/u/janedoe?token=secret", method: "GET", headers: { "x-request-id": ID, cookie: "ch_session=abc" } },
      { routerKind: "App Router", routePath: "/(site)/u/[username]", routeType: "render", renderSource: "server-rendering", revalidateReason: undefined },
    );
    expect(lines[0]).toMatchObject({ event: "request.unhandled", requestId: ID, path: "/u/janedoe", routeType: "render" });
    expect(reports[0]).toMatchObject({
      source: "render",
      event: "request.unhandled",
      requestId: ID,
      error: { message: "render failed", digest: "123456" },
    });
    expect(reports[0]!.tags).toEqual({ method: "GET", routePath: "/(site)/u/[username]", routeType: "render", renderSource: "server-rendering" });
    expect(JSON.stringify(reports[0])).not.toContain("janedoe");
    expect(JSON.stringify(reports[0])).not.toContain("ch_session");
    expect(JSON.stringify(reports[0])).not.toContain("secret");
  });
});

describe("OpenTelemetry registration", () => {
  const OTEL_KEYS = ["NEXT_RUNTIME", "OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "OTEL_SDK_DISABLED", "OTEL_SERVICE_NAME"];
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = Object.fromEntries(OTEL_KEYS.map((k) => [k, process.env[k]]));
    for (const k of OTEL_KEYS) delete process.env[k];
    registerOTel.mockClear();
    installServerShutdown.mockClear();
  });
  afterEach(() => {
    for (const k of OTEL_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("is off without an OTLP endpoint, or outside the Node.js runtime, or when the SDK is disabled", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    await register();
    process.env.NEXT_RUNTIME = "edge";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector:4318";
    await register();
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_SDK_DISABLED = "true";
    await register();
    expect(registerOTel).not.toHaveBeenCalled();
    // Shutdown is installed in the Node.js runtime whether or not tracing is on.
    expect(installServerShutdown).toHaveBeenCalledTimes(2);
    expect(otelEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: "  " })).toBe(false);
    expect(otelEnabled({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://c:4318/v1/traces" })).toBe(true);
  });

  it("registers @vercel/otel when an endpoint is set in the Node.js runtime", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector:4318";
    await register();
    expect(registerOTel).toHaveBeenCalledWith({ serviceName: "beehub" });
  });

  it("adds the active span's traceId to log lines", async () => {
    // The SDK installs a context manager when tracing is on; a minimal one stands in for it here.
    const als = new AsyncLocalStorage<Context>();
    const manager: ContextManager = {
      active: () => als.getStore() ?? ROOT_CONTEXT,
      with: (ctx, fn, thisArg, ...args) => als.run(ctx, () => fn.call(thisArg, ...args)),
      bind: (_ctx, target) => target,
      enable: () => manager,
      disable: () => manager,
    };
    otelContext.setGlobalContextManager(manager);
    onTestFinished(() => otelContext.disable());
    const lines = captureLogs();
    const spanContext = { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331", traceFlags: 1 };
    await otelContext.with(trace.setSpan(otelContext.active(), trace.wrapSpanContext(spanContext)), async () => logger.error("traced"));
    logger.error("untraced");
    expect(lines.map((l) => l.traceId)).toEqual([spanContext.traceId, undefined]);
  });
});

describe("Prometheus rendering", () => {
  it("renders counters and cumulative histogram buckets with escaped labels", () => {
    const c = counter("test_things_total", "Things.");
    c.inc({ kind: 'a"b' });
    c.inc({ kind: 'a"b' }, 2);
    const h = histogram("test_latency_seconds", "Latency.", [0.1, 1]);
    h.observe({ route: "x" }, 0.05);
    h.observe({ route: "x" }, 0.5);
    h.observe({ route: "x" }, 5);
    const text = renderPrometheus([{ name: "test_gauge", help: "G.", samples: [{ labels: { s: "on" }, value: 7 }] }]);
    expect(text).toContain("# TYPE test_things_total counter");
    expect(text).toContain('test_things_total{kind="a\\"b"} 3');
    expect(text).toContain("# TYPE test_latency_seconds histogram");
    expect(text).toContain('test_latency_seconds_bucket{route="x",le="0.1"} 1');
    expect(text).toContain('test_latency_seconds_bucket{route="x",le="1"} 2');
    expect(text).toContain('test_latency_seconds_bucket{route="x",le="+Inf"} 3');
    expect(text).toContain('test_latency_seconds_sum{route="x"} 5.55');
    expect(text).toContain('test_latency_seconds_count{route="x"} 3');
    expect(text).toContain("# TYPE test_gauge gauge\ntest_gauge{s=\"on\"} 7");
  });
});
