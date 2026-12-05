import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { entityMetadata, excerpt, NOINDEX, ROBOTS_DISALLOW } from "@/lib/seo";
import { parseEnv } from "@/server/env";
import robots from "@/app/robots";
import manifest from "@/app/manifest";
import { proxy } from "@/proxy";

// Route handlers call connection(), which needs a request scope; tests call them directly.
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => undefined }));
// SITE_INDEXABLE as read by robots.ts and the proxy, switchable per test.
const site = vi.hoisted(() => ({ indexable: true }));
vi.mock("@/server/seo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/seo")>()),
  siteIndexable: () => site.indexable,
}));
// The proxy's 404 gate looks entities up in the database; nothing here hits an entity page.
vi.mock("@/server/entity-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/entity-gate")>()),
  isEntityVisible: vi.fn(async () => false),
}));

describe("excerpt", () => {
  it("flattens whitespace and cuts long text on a word boundary", () => {
    expect(excerpt("  Hello\n\n world  ")).toBe("Hello world");
    expect(excerpt("")).toBeUndefined();
    expect(excerpt(null)).toBeUndefined();
    const long = excerpt("word ".repeat(60))!;
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("word…")).toBe(true);
  });
});

describe("entityMetadata", () => {
  it("sets description, canonical, Open Graph and Twitter tags, and the site image", () => {
    const m = entityMetadata({ title: "Study AI", description: "Helps students", path: "/p/study-ai", indexable: true });
    expect(m.description).toBe("Helps students");
    expect(m.alternates?.canonical).toBe("/p/study-ai");
    expect(m.openGraph).toMatchObject({ title: "Study AI", description: "Helps students", url: "/p/study-ai", siteName: "BeeHub" });
    expect(m.openGraph).toHaveProperty("images");
    expect(m.twitter).toMatchObject({ card: "summary_large_image", title: "Study AI" });
    expect(m.robots).toBeUndefined();
  });

  it("leaves og:image to the segment's own image file, and marks hidden entities noindex", () => {
    const m = entityMetadata({ title: "x", path: "/p/x", indexable: false, image: "segment" });
    // Next fills og:image from opengraph-image only when the page sets no `images` key.
    expect(m.openGraph).not.toHaveProperty("images");
    expect(m.robots).toEqual(NOINDEX);
    expect(m.description).toBeTruthy();
  });
});

describe("robots.txt", () => {
  it("allows the site, blocks private areas and points to the sitemap", async () => {
    site.indexable = true;
    const r = await robots();
    expect(r.rules).toMatchObject({ userAgent: "*", allow: "/", disallow: ROBOTS_DISALLOW });
    for (const path of ["/api/", "/settings", "/messages", "/moderation", "/dev"]) expect(ROBOTS_DISALLOW).toContain(path);
    expect(r.sitemap).toMatch(/^https?:\/\/[^/]+\/sitemap\.xml$/);
  });

  it("disallows everything on staging", async () => {
    site.indexable = false;
    try {
      const r = await robots();
      expect(r.rules).toEqual({ userAgent: "*", disallow: "/" });
      expect(r.sitemap).toBeUndefined();
    } finally {
      site.indexable = true;
    }
  });
});

describe("SITE_INDEXABLE", () => {
  const base = { DATABASE_URL: "postgres://x" } as unknown as NodeJS.ProcessEnv;
  it("defaults to indexable and accepts false", () => {
    expect(parseEnv(base).SITE_INDEXABLE).toBe(true);
    expect(parseEnv({ ...base, SITE_INDEXABLE: "false" }).SITE_INDEXABLE).toBe(false);
  });

  it("reads the switch the way Caddy does: empty is true, anything but true or false is rejected", () => {
    expect(parseEnv({ ...base, SITE_INDEXABLE: "" }).SITE_INDEXABLE).toBe(true);
    expect(parseEnv({ ...base, SITE_INDEXABLE: "true" }).SITE_INDEXABLE).toBe(true);
    for (const v of ["0", "no", "FALSE", "False"]) {
      expect(() => parseEnv({ ...base, SITE_INDEXABLE: v })).toThrow(/SITE_INDEXABLE/);
    }
  });

  it("makes the proxy send X-Robots-Tag: noindex, and keeps the CSP nonce on metadata routes", async () => {
    site.indexable = true;
    const open = await proxy(new NextRequest("http://localhost/robots.txt"));
    expect(open.headers.get("x-robots-tag")).toBeNull();
    expect(open.headers.get("content-security-policy")).toMatch(/'nonce-[A-Za-z0-9+/]+=*'/);
    site.indexable = false;
    try {
      const staging = await proxy(new NextRequest("http://localhost/discover"));
      expect(staging.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(staging.headers.get("content-security-policy")).toMatch(/'nonce-[A-Za-z0-9+/]+=*'/);
    } finally {
      site.indexable = true;
    }
  });
});

describe("manifest", () => {
  it("names the app and lists the icons", () => {
    const m = manifest();
    expect(m.name).toBe("BeeHub");
    expect(m.start_url).toBe("/");
    expect(m.icons?.map((i) => i.src)).toEqual(["/icon.png", "/apple-icon.png"]);
  });
});
