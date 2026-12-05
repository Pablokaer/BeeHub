import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import nextConfig from "../../next.config";
import { THEME_SCRIPT } from "@/components/shell/theme";
import { buildCsp, createNonce, cspHeaderName, REACT_SHELL_TIME_SCRIPT, REPORTING_ENDPOINTS } from "@/lib/csp";
import { proxy } from "@/proxy";

// The proxy's 404 gate looks entities up in the database; here every entity is missing.
vi.mock("@/server/entity-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/entity-gate")>()),
  isEntityVisible: vi.fn(async () => false),
}));

const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.split(" ")[0] === name);

describe("content security policy", () => {
  it("allows scripts only from our origin, the nonce, the theme script and React's shell timing script", () => {
    const csp = buildCsp("abc123");
    const hash = (s: string) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;
    expect(directive(csp, "script-src")).toBe(`script-src 'self' 'nonce-abc123' ${hash(THEME_SCRIPT)} ${hash(REACT_SHELL_TIME_SCRIPT)}`);
    // The prerendered shell's `<script id="_R_">` body; must match React's exactly.
    expect(directive(csp, "script-src")).toContain("'sha256-7mu4H06fwDCjmnxxr/xNHyuQC6pLTHr4M2E4jXw5WZs='");
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
  });

  // Guards React upgrades: if React changes the script, its hash in the policy goes stale.
  // Cache Components renders with the experimental build, so check both.
  it.each(["react-dom", "react-dom-experimental"])("hashes the shell timing script exactly as Next's bundled %s writes it", (build) => {
    const nextDir = path.dirname(createRequire(import.meta.url).resolve("next/package.json"));
    const reactDomServer = readFileSync(path.join(nextDir, `dist/compiled/${build}/cjs/react-dom-server.node.production.js`), "utf8");
    expect(reactDomServer).toContain(`shellTimeRuntimeScript = stringToPrecomputedChunk(\n    ${JSON.stringify(REACT_SHELL_TIME_SCRIPT)}`);
  });

  it("keeps 'unsafe-inline' only for style attributes", () => {
    const csp = buildCsp("abc123");
    expect(directive(csp, "style-src")).toBe("style-src 'self' 'nonce-abc123'");
    expect(directive(csp, "style-src-attr")).toBe("style-src-attr 'unsafe-inline'");
    expect(csp.match(/'unsafe-inline'/g)).toHaveLength(1);
    expect(directive(csp, "object-src")).toBe("object-src 'none'");
    expect(directive(csp, "frame-ancestors")).toBe("frame-ancestors 'none'");
  });

  it("relaxes only what the dev server needs in development", () => {
    const csp = buildCsp("abc123", { isDev: true });
    expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
    expect(directive(csp, "script-src")).not.toContain("'unsafe-inline'");
    expect(directive(csp, "connect-src")).toBe("connect-src 'self' ws: wss:");
  });

  it("creates unpredictable nonces in the format Next.js extracts", () => {
    const a = createNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(createNonce()).not.toBe(a);
  });

  it("can ship as report-only for a staged rollout", () => {
    expect(cspHeaderName(false)).toBe("Content-Security-Policy");
    expect(cspHeaderName(true)).toBe("Content-Security-Policy-Report-Only");
  });

  it("sends violation reports to /api/csp-report through the Reporting API, with report-uri as the fallback", () => {
    for (const isDev of [false, true]) {
      const csp = buildCsp("abc123", { isDev });
      expect(directive(csp, "report-to")).toBe("report-to csp");
      expect(directive(csp, "report-uri")).toBe("report-uri /api/csp-report");
    }
    expect(REPORTING_ENDPOINTS).toBe('csp="/api/csp-report"');
  });

  it("the proxy sends the Reporting-Endpoints header the policy's report-to names, on pages and the not-found rewrite", async () => {
    for (const path of ["/discover", "/p/missing"]) {
      const res = await proxy(new NextRequest(`http://localhost${path}`));
      expect(res.headers.get("reporting-endpoints")).toBe('csp="/api/csp-report"');
      expect(directive(res.headers.get("content-security-policy")!, "report-to")).toBe("report-to csp");
    }
  });

  it("the proxy sends a fresh nonce on the request (for Next.js) and the response (for the browser)", async () => {
    const first = await proxy(new NextRequest("http://localhost/discover"));
    const second = await proxy(new NextRequest("http://localhost/discover"));
    const csp = first.headers.get("content-security-policy")!;
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]+=*'/);
    expect(second.headers.get("content-security-policy")).not.toBe(csp);
    // NextResponse.next({ request: { headers } }) forwards overridden request headers this way.
    expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
  });

  it("still redirects signed-out visitors away from member pages", async () => {
    const res = await proxy(new NextRequest("http://localhost/feed"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost/login?next=%2Ffeed");
  });

  it("keeps the nonce when the 404 gate rewrites to the not-found page", async () => {
    const res = await proxy(new NextRequest("http://localhost/p/missing"));
    expect(res.headers.get("x-middleware-rewrite")).toBe("http://localhost/_entity-not-found");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]+=*'/);
    expect(res.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
  });

  it("gives API routes a fixed policy, except the media routes that set their own", async () => {
    const rules = await nextConfig.headers!();
    const cspRules = rules.filter((r) => r.headers.some((h) => h.key === "Content-Security-Policy"));
    expect(cspRules).toHaveLength(1);
    const matches = getPathMatch(cspRules[0]!.source, { strict: true, removeUnnamedParams: true });
    expect(matches("/api/me")).toBeTruthy();
    expect(matches("/api/messages/abc/stream")).toBeTruthy();
    expect(matches("/api/avatars/abc")).toBe(false);
    expect(matches("/api/media/u/abc.webp")).toBe(false);
    expect(matches("/discover")).toBe(false);
  });
});
