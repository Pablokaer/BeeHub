import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { trace, type Span } from "@opentelemetry/api";
import type { Env } from "@/server/env";
import type { ErrorReport } from "@/server/observability/reporter";

// Route handlers are called directly, outside a request scope.
vi.mock("next/headers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/headers")>()),
  headers: async () => new Headers(),
}));

const config = { APP_URL: "https://beehub.app", ALLOWED_ORIGINS: [] as string[], TRUSTED_PROXY_HOPS: 0 };
vi.mock("@/server/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/env")>()),
  env: () => config as unknown as Env,
}));
// The endpoint's rate limit uses the database; its rules are checked in tests/integration/client-errors.test.ts.
const rateLimit = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("@/server/security/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/security/rate-limit")>()),
  rateLimit,
}));
vi.mock("@vercel/otel", () => ({ registerOTel: vi.fn() }));
vi.mock("@/server/shutdown", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/shutdown")>()),
  installServerShutdown: vi.fn(),
}));

const { renderPrometheus, resetMetrics } = await import("@/server/observability/metrics");
const { reportError, setErrorReporter, currentRelease } = await import("@/server/observability/reporter");
const { otelLogReporter, createErrorReporter, installErrorReporter, ERROR_REPORTERS } = await import("@/server/observability/reporters");
const { installProcessErrorHandlers } = await import("@/server/observability/process-errors");
const { parseClientError, readBodyCapped, CLIENT_ERROR_MAX_BYTES } = await import("@/server/observability/client-errors");
const { buildClientErrorPayload, pathSection, reportClientError, sanitizeClientText } = await import("@/lib/client-errors");
const { POST } = await import("@/app/api/client-errors/route");
const { register } = await import("@/instrumentation");
const { RateLimitError } = await import("@/server/errors");

function captureLogs() {
  const lines: Record<string, unknown>[] = [];
  const push = (line: string) => void lines.push(JSON.parse(line));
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

const report = (over: Partial<ErrorReport> = {}): ErrorReport => ({
  source: "api",
  event: "api.unhandled",
  error: { name: "TypeError", message: "x is undefined", stack: "TypeError: x is undefined\n    at f (src/a.ts:1:2)", digest: "123" },
  requestId: "req-0123456789",
  tags: { method: "GET" },
  ...over,
});

beforeEach(() => {
  resetMetrics();
  rateLimit.mockClear();
  config.TRUSTED_PROXY_HOPS = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setErrorReporter(null);
});

describe("built-in log/OpenTelemetry reporter", () => {
  it("logs error.reported, records the exception on the active span and counts it", () => {
    const lines = captureLogs();
    const span = { recordException: vi.fn(), setStatus: vi.fn(), setAttributes: vi.fn(), spanContext: () => ({ traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331", traceFlags: 1 }) };
    vi.spyOn(trace, "getActiveSpan").mockReturnValue(span as unknown as Span);
    otelLogReporter.report(report({ release: "abc1234" }));
    expect(lines[0]).toMatchObject({
      level: "error",
      event: "error.reported",
      source: "api",
      reportedEvent: "api.unhandled",
      err: { name: "TypeError", message: "x is undefined" },
      digest: "123",
      requestId: "req-0123456789",
      release: "abc1234",
      tags: { method: "GET" },
    });
    expect(span.recordException).toHaveBeenCalledWith(expect.objectContaining({ name: "TypeError", message: "x is undefined" }));
    expect(span.setStatus).toHaveBeenCalledWith(expect.objectContaining({ code: 2 }));
    expect(span.setAttributes).toHaveBeenCalledWith({ "error.source": "api", "error.event": "api.unhandled" });
    expect(renderPrometheus()).toContain('beehub_error_reports_total{source="api",event="api.unhandled"} 1');
  });

  it("works without an active span, and the logger redacts denylisted tag keys", () => {
    const lines = captureLogs();
    otelLogReporter.report(report({ tags: { email: "a@b.co", routePath: "/(site)/u/[username]" } }));
    expect(lines[0]!.tags).toEqual({ email: "[redacted]", routePath: "/(site)/u/[username]" });
  });

  it("is selected by ERROR_REPORTER: otel by default, none, unknown names fall back to otel", async () => {
    expect(await createErrorReporter(undefined)).toBe(otelLogReporter);
    expect(await createErrorReporter(" OTEL ")).toBe(otelLogReporter);
    expect(await createErrorReporter("none")).toBe(await ERROR_REPORTERS.none!());
    vi.stubEnv("LOG_LEVEL", "warn");
    const lines = captureLogs();
    expect(await createErrorReporter("sentyr")).toBe(otelLogReporter);
    expect(lines[0]).toMatchObject({ event: "error_reporter.unknown", reporter: "sentyr" });
  });

  it("installErrorReporter wires the adapter into reportError, and survives a failing factory", async () => {
    const lines = captureLogs();
    await installErrorReporter("otel");
    await reportError(new Error("boom at https://x.io/?token=1"), { source: "job", event: "job.failed" });
    expect(lines.find((l) => l.event === "error.reported")).toMatchObject({ source: "job", reportedEvent: "job.failed", err: { message: "boom at [url]" } });

    ERROR_REPORTERS.broken = () => {
      throw new Error("no DSN");
    };
    try {
      await installErrorReporter("broken");
      expect(lines.find((l) => l.event === "error_reporter.install_failed")).toBeDefined();
      lines.length = 0;
      await reportError(new Error("still reported"), { source: "job", event: "job.failed" });
      expect(lines.find((l) => l.event === "error.reported")).toBeDefined();
    } finally {
      delete ERROR_REPORTERS.broken;
    }
  });

  it("register() installs the configured reporter in the Node.js runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("ERROR_REPORTER", "");
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");
    const lines = captureLogs();
    await register();
    await reportError(new Error("after register"), { source: "render", event: "request.unhandled" });
    expect(lines.find((l) => l.event === "error.reported")).toMatchObject({ source: "render" });
  });

  it("tags reports with APP_RELEASE when it looks like a version", async () => {
    const reports = captureReports();
    vi.stubEnv("APP_RELEASE", "4f2a9c1");
    await reportError(new Error("x"), { source: "api", event: "api.unhandled" });
    expect(reports[0]!.release).toBe("4f2a9c1");
    expect(currentRelease("not a release\n")).toBeUndefined();
    expect(currentRelease("")).toBeUndefined();
  });

  it("scrubs reports with the log scrubber (JWTs, bearer tokens, public IPs)", async () => {
    const reports = captureReports();
    await reportError(new Error("auth Bearer abcdefghijklmnop from 203.0.113.9 jwt eyJhbGciOi.eyJzdWIiOi.sig"), { source: "api", event: "api.unhandled" });
    expect(reports[0]!.error.message).toBe("auth Bearer [redacted] from [ip] jwt [jwt]");
  });
});

describe("worker process errors", () => {
  function fakeProcess() {
    const proc = new EventEmitter() as EventEmitter & { exit: (code?: number) => void; exits: (number | undefined)[] };
    proc.exits = [];
    proc.exit = (code?: number) => void proc.exits.push(code);
    return proc;
  }

  it("logs, reports and exits with code 1 on an uncaught exception or unhandled rejection", async () => {
    for (const [signal, event] of [
      ["uncaughtException", "worker.uncaught_exception"],
      ["unhandledRejection", "worker.unhandled_rejection"],
    ] as const) {
      const lines = captureLogs();
      const reports = captureReports();
      const proc = fakeProcess();
      installProcessErrorHandlers({ process: proc as unknown as NodeJS.Process, fields: { workerId: "w1" } });
      proc.emit(signal, new Error("fatal for x@y.org"));
      await vi.waitFor(() => expect(proc.exits).toEqual([1]));
      expect(lines.find((l) => l.event === event)).toMatchObject({ workerId: "w1", err: { message: "fatal for [address]" } });
      expect(reports).toMatchObject([{ source: "worker", event, error: { message: "fatal for [address]" } }]);
      vi.restoreAllMocks();
    }
  });

  it("exits at once on a second fatal error while the first is being reported", async () => {
    captureLogs();
    let release!: () => void;
    setErrorReporter({ report: () => new Promise<void>((r) => (release = r)) });
    const proc = fakeProcess();
    installProcessErrorHandlers({ process: proc as unknown as NodeJS.Process });
    proc.emit("uncaughtException", new Error("first"));
    proc.emit("uncaughtException", new Error("second"));
    expect(proc.exits).toEqual([1]);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    await vi.waitFor(() => expect(proc.exits).toEqual([1, 1]));
  });
});

describe("browser error payloads", () => {
  it("removes the own origin, query strings, other URLs, addresses and token parameters", () => {
    const origin = "https://beehub.app";
    const stack = "Error: boom\n    at f (https://beehub.app/_next/static/chunks/app.js?dpl=abc:1:234)\n    at g (https://cdn.other.io/x.js:2:3)";
    expect(sanitizeClientText(stack, 4000, origin)).toBe("Error: boom\n    at f (/_next/static/chunks/app.js:1:234)\n    at g ([url])");
    expect(sanitizeClientText("failed /reset-password?token=abc#frag for ana@example.org with code=123456", 500, origin)).toBe(
      "failed /reset-password for [address] with code=[redacted]",
    );
    expect(sanitizeClientText("x".repeat(600), 500)).toHaveLength(500);
  });

  it("keeps only the first path segment", () => {
    expect(pathSection("/u/janedoe")).toBe("/u");
    expect(pathSection("/messages/abc?x=1")).toBe("/messages");
    expect(pathSection("/")).toBe("/");
    expect(pathSection("/Ünïcode/x")).toBe("/");
  });

  it("builds a payload with the digest, section and boundary, and drops opaque cross-origin errors", () => {
    const err = Object.assign(new Error("An error occurred in the Server Components render."), { digest: "2914717" });
    expect(buildClientErrorPayload(err, { kind: "boundary", boundary: "app", pathname: "/u/janedoe" })).toMatchObject({
      kind: "boundary",
      name: "Error",
      digest: "2914717",
      section: "/u",
      boundary: "app",
    });
    expect(buildClientErrorPayload("Script error.", { kind: "error" })).toBeNull();
    expect(buildClientErrorPayload(undefined, { kind: "unhandledrejection" })).toMatchObject({ name: "NonError", message: "undefined" });
    expect(buildClientErrorPayload(Object.assign(new Error("x"), { digest: "<bad>" }), { kind: "error" })).not.toHaveProperty("digest");
  });

  it("reportClientError posts once per distinct error, same-origin, at most 10 per page", () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("window", { location: { origin: "https://beehub.app", pathname: "/feed" } });
    vi.stubGlobal("fetch", fetch);
    const same = new Error("same");
    reportClientError(same, { kind: "error" });
    reportClientError(same, { kind: "error" });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/client-errors");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", keepalive: true });
    expect(JSON.parse(init.body as string)).toMatchObject({ kind: "error", name: "Error", message: "same", section: "/feed" });
    for (let i = 0; i < 20; i++) reportClientError(new Error(`distinct ${i}`), { kind: "error" });
    expect(fetch).toHaveBeenCalledTimes(10);
  });
});

describe("POST /api/client-errors", () => {
  const valid = { kind: "error", name: "TypeError", message: "x is undefined for ana@example.org", stack: "TypeError: x\n    at f (/_next/a.js:1:2)", section: "/feed" };
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    POST(
      new NextRequest("http://internal:3000/api/client-errors", {
        method: "POST",
        headers: { origin: "https://beehub.app", "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );

  it("accepts a same-origin report, scrubs it and reports it as source client", async () => {
    const lines = captureLogs();
    const reports = captureReports();
    const res = await post({ ...valid, extra: "dropped", digest: "abc123", boundary: "app" });
    expect(res.status).toBe(204);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      source: "client",
      event: "client.error",
      error: { name: "TypeError", message: "x is undefined for [address]", digest: "abc123" },
      tags: { kind: "error", boundary: "app", section: "/feed" },
    });
    expect(JSON.stringify(reports[0])).not.toContain("dropped");
    expect(lines.find((l) => l.event === "client.error")).toMatchObject({ kind: "error", section: "/feed" });
    expect(renderPrometheus()).toContain('beehub_errors_total{source="client"} 1');
    expect(rateLimit).toHaveBeenCalledWith("clientError", "*", expect.objectContaining({ limit: expect.any(Number) }));
  });

  it("rate-limits per hashed client address behind a trusted proxy", async () => {
    captureLogs();
    config.TRUSTED_PROXY_HOPS = 1;
    expect((await post(valid, { "x-forwarded-for": "203.0.113.9" })).status).toBe(204);
    const [rule, subject] = rateLimit.mock.calls[0] as unknown as [string, string];
    expect(rule).toBe("clientError");
    expect(subject).toMatch(/^[0-9a-f]{32}$/);
    expect(subject).not.toContain("203.0.113.9");
    rateLimit.mockRejectedValueOnce(new RateLimitError());
    expect((await post(valid, { "x-forwarded-for": "203.0.113.9" })).status).toBe(429);
  });

  it("refuses cross-site requests", async () => {
    const reports = captureReports();
    expect((await post(valid, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(valid, { origin: "" })).status).toBe(403);
    expect((await post(valid, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post(valid, { "sec-fetch-site": "same-site" })).status).toBe(403);
    expect(reports).toHaveLength(0);
    expect(rateLimit).not.toHaveBeenCalled();
  });

  it("refuses non-JSON, oversized and malformed bodies", async () => {
    const reports = captureReports();
    expect((await post(valid, { "content-type": "text/plain" })).status).toBe(422);
    expect((await post({ ...valid, stack: "s".repeat(CLIENT_ERROR_MAX_BYTES) })).status).toBe(413);
    expect((await post("{not json")).status).toBe(422);
    expect((await post({ ...valid, kind: "other" })).status).toBe(422);
    expect((await post({ ...valid, name: "<script>" })).status).toBe(422);
    expect((await post({ ...valid, section: "/u/janedoe" })).status).toBe(422);
    expect((await post({ ...valid, message: "m".repeat(501) })).status).toBe(422);
    expect(reports).toHaveLength(0);
  });

  it("reads at most the cap even without a Content-Length", async () => {
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(CLIENT_ERROR_MAX_BYTES));
        c.enqueue(new Uint8Array(10));
        c.close();
      },
    });
    const req = new Request("http://x/api/client-errors", { method: "POST", body: big, duplex: "half" } as RequestInit);
    await expect(readBodyCapped(req)).rejects.toThrow();
    expect(() => parseClientError(JSON.stringify({ ...valid, digest: "a b" }))).toThrow(/Invalid/);
  });
});
