import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { CSP_REPORT_MAX_BYTES, receiveCspReport } from "@/server/csp-reports";
import { handleApi } from "@/server/http";
import { renderPrometheus, resetMetrics } from "@/server/observability/metrics";
import { POST } from "@/app/api/csp-report/route";

const URL_ = "http://localhost/api/csp-report";

const reportingApi = (body: Record<string, unknown>) => [
  { type: "csp-violation", age: 1, url: "https://beehub.test/u/ana", user_agent: "test", body },
];

const send = (body: unknown, contentType = "application/reports+json", extra: Record<string, string> = {}) =>
  POST(new Request(URL_, { method: "POST", headers: { "content-type": contentType, ...extra }, body: typeof body === "string" ? body : JSON.stringify(body) }));

const clearBuckets = () => db.rateLimit.deleteMany({ where: { key: { startsWith: "cspReport" } } });

describe("POST /api/csp-report", () => {
  beforeEach(async () => {
    await clearBuckets();
    resetMetrics();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await clearBuckets();
  });

  it("logs a scrubbed summary of a Reporting API report and counts it", async () => {
    const warn = vi.spyOn(logger, "warn");
    const res = await send(
      reportingApi({
        documentURL: "https://beehub.test/projects/secret-project/manage?token=abc",
        blockedURL: "https://evil.example.com/x.js?user=ana@example.org",
        effectiveDirective: "script-src-elem",
        disposition: "report",
        sample: "alert('ana@example.org')",
        sourceFile: "https://beehub.test/u/ana",
      }),
    );
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("csp.violation", {
      directive: "script-src-elem",
      blockedHost: "evil.example.com",
      route: "/projects/:param/manage",
      disposition: "report",
    });
    expect(renderPrometheus()).toContain('beehub_csp_violations_total{directive="script-src-elem",disposition="report"} 1');
  });

  it("accepts the legacy report-uri format", async () => {
    const warn = vi.spyOn(logger, "warn");
    const res = await send(
      { "csp-report": { "document-uri": "https://beehub.test/u/ana", "blocked-uri": "inline", "violated-directive": "style-src-elem 'self'", disposition: "enforce" } },
      "application/csp-report",
    );
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledWith("csp.violation", { directive: "style-src-elem", blockedHost: "inline", route: "/u/:param", disposition: "enforce" });
  });

  it("ignores other report types and caps the reports read from one batch", async () => {
    const warn = vi.spyOn(logger, "warn");
    const one = { type: "csp-violation", body: { documentURL: "https://beehub.test/feed", blockedURL: "eval", effectiveDirective: "script-src" } };
    const res = await send([{ type: "deprecation", body: {} }, ...Array.from({ length: 30 }, () => one)]);
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(10);
    expect(renderPrometheus()).toContain('beehub_csp_violations_total{directive="script-src",disposition="enforce"} 10');
  });

  it("refuses a body declared larger than the limit before touching the rate limiter", async () => {
    const res = await send("[]", "application/reports+json", { "content-length": String(CSP_REPORT_MAX_BYTES + 1) });
    expect(res.status).toBe(413);
    expect(await db.rateLimit.count({ where: { key: { startsWith: "cspReport" } } })).toBe(0);
  });

  it("refuses a body that streams past the limit without a content-length", async () => {
    const chunk = new TextEncoder().encode("x".repeat(4096));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < 10) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const req = new Request(URL_, { method: "POST", headers: { "content-type": "application/reports+json" }, body: stream, duplex: "half" } as RequestInit);
    expect((await POST(req)).status).toBe(413);
  });

  it("refuses other content types and bodies that are not JSON", async () => {
    expect((await send("{}", "text/plain")).status).toBe(415);
    expect((await send("not json")).status).toBe(400);
  });

  it("rate-limits reports (one site-wide bucket when the client address is unknown)", async () => {
    const limits = { perClient: { limit: 2, windowSec: 600 }, global: { limit: 2, windowSec: 600 } };
    const call = () => handleApi(() => receiveCspReport(new Request(URL_, { method: "POST", headers: { "content-type": "application/reports+json" }, body: "[]" }), limits));
    expect((await call()).status).toBe(204);
    expect((await call()).status).toBe(204);
    const limited = await call();
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe("RATE_LIMITED");
  });
});
