import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { blockedHostOf, directiveOf, parseCspReports, routePatternOf, STATIC_SEGMENTS } from "@/server/csp-reports";
import { staticRouteSegments } from "@/lib/route-segments";

describe("CSP report summaries", () => {
  it("keeps only known directive names", () => {
    expect(directiveOf("script-src-elem")).toBe("script-src-elem");
    expect(directiveOf("style-src 'self' 'nonce-abc'")).toBe("style-src");
    expect(directiveOf("x-made-up ana@example.org")).toBe("other");
    expect(directiveOf("")).toBe("other");
  });

  it("reduces the blocked URL to a host, a keyword or a scheme", () => {
    expect(blockedHostOf("https://cdn.example.com/a.js?token=abc")).toBe("cdn.example.com");
    expect(blockedHostOf("wss://socket.example.com/x")).toBe("socket.example.com");
    expect(blockedHostOf("inline")).toBe("inline");
    expect(blockedHostOf("eval")).toBe("eval");
    expect(blockedHostOf("data:image/png;base64,AAAA")).toBe("data");
    expect(blockedHostOf("chrome-extension://abcdef/script.js")).toBe("chrome-extension");
    expect(blockedHostOf("ana@example.org")).toBe("other");
    expect(blockedHostOf("")).toBe("unknown");
  });

  it("replaces ids, slugs and handles in the page path", () => {
    expect(routePatternOf("https://beehub.test/u/ana?tab=posts#x")).toBe("/u/:param");
    expect(routePatternOf("https://beehub.test/projects/my-project/manage")).toBe("/projects/:param/manage");
    expect(routePatternOf("https://beehub.test/settings/security")).toBe("/settings/security");
    expect(routePatternOf("https://beehub.test/")).toBe("/");
    expect(routePatternOf("not a url")).toBe("unknown");
  });

  it("keeps the static segments read from the app directory", () => {
    const fromAppDir = staticRouteSegments(path.resolve(import.meta.dirname, "../../src/app"));
    expect([...STATIC_SEGMENTS].sort()).toEqual(fromAppDir);
    expect(fromAppDir).toEqual(expect.arrayContaining(["u", "projects", "manage", "settings", "robots.txt", "sitemap.xml"]));
    expect(fromAppDir).not.toContain("api");
  });

  it("turns a segment it does not know into :param", () => {
    expect(routePatternOf("https://beehub.test/brand-new-page/ana")).toBe("/:param/:param");
    expect(routePatternOf("https://beehub.test/u/ANA.Smith@example.org/posts")).toBe("/u/:param/posts");
  });

  it("reports every segment as :param when no list was built in", async () => {
    vi.resetModules();
    vi.stubEnv("BEEHUB_ROUTE_SEGMENTS", "");
    try {
      const fresh = await import("@/server/csp-reports");
      expect(fresh.STATIC_SEGMENTS.size).toBe(0);
      expect(fresh.routePatternOf("https://beehub.test/u/ana/posts")).toBe("/:param/:param/:param");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("reads both report formats and nothing else", () => {
    const body = { documentURL: "https://beehub.test/feed", blockedURL: "https://x.example/a", effectiveDirective: "img-src", disposition: "report" };
    expect(parseCspReports([{ type: "csp-violation", body }])).toEqual([{ directive: "img-src", blockedHost: "x.example", route: "/feed", disposition: "report" }]);
    expect(parseCspReports({ "csp-report": { "document-uri": "https://beehub.test/feed", "blocked-uri": "eval", "effective-directive": "script-src" } })).toEqual([
      { directive: "script-src", blockedHost: "eval", route: "/feed", disposition: "enforce" },
    ]);
    expect(parseCspReports([{ type: "deprecation", body }, "x", null])).toEqual([]);
    expect(parseCspReports({ hello: "world" })).toEqual([]);
    expect(parseCspReports(null)).toEqual([]);
  });
});

describe("staticRouteSegments", () => {
  it("lists page folders and metadata routes, never groups, dynamic segments, private folders, slots or api", () => {
    const root = mkdtempSync(path.join(tmpdir(), "beehub-app-"));
    try {
      const dir = (rel: string) => mkdirSync(path.join(root, rel), { recursive: true });
      const file = (rel: string) => writeFileSync(path.join(root, rel), "");
      dir("(site)/u/[username]/posts");
      dir("(app)/Settings/_parts");
      dir("(app)/feed/@modal/(.)photo");
      dir("api/health");
      dir("actions");
      file("robots.ts");
      file("sitemap.ts");
      file("manifest.ts");
      file("opengraph-image.png");
      file("opengraph-image.alt.txt");
      file("layout.tsx");
      file("(site)/u/[username]/page.tsx");
      expect(staticRouteSegments(root)).toEqual(
        ["feed", "manifest.webmanifest", "opengraph-image", "posts", "robots.txt", "settings", "sitemap.xml", "u"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
