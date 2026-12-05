import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { blockedHostOf, directiveOf, parseCspReports, routePatternOf, STATIC_SEGMENTS } from "@/server/csp-reports";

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

  it("knows every static segment of the app's pages", () => {
    const appDir = path.resolve(import.meta.dirname, "../../src/app");
    const missing = new Set<string>();
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (!statSync(full).isDirectory()) continue;
        if (dir === appDir && (entry === "api" || entry === "actions")) continue;
        if (!/^[([_]/.test(entry) && !STATIC_SEGMENTS.has(entry)) missing.add(entry);
        walk(full);
      }
    };
    walk(appDir);
    expect([...missing]).toEqual([]);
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
