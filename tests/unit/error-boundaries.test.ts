import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { errorDigest } from "@/lib/error-digest";

// LAUNCH-20: every route group has its own error boundary (so a failure keeps its layout), and every
// boundary recovers with retry(), which re-fetches; reset() only re-renders, so a server error stays.
const app = path.resolve(import.meta.dirname, "../../src/app");

describe("error boundaries", () => {
  const groups = readdirSync(app, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\(.+\)$/.test(d.name))
    .map((d) => d.name);

  it.each(groups)("route group %s has an error.tsx", (group) => {
    expect(existsSync(path.join(app, group, "error.tsx"))).toBe(true);
  });

  const boundaries = [...groups.map((g) => path.join(app, g, "error.tsx")), path.join(app, "global-error.tsx")].filter((f) => existsSync(f));

  it.each(boundaries)("%s uses retry, not reset", (file) => {
    const source = readFileSync(file, "utf8");
    expect(source).toMatch(/\bretry\b/);
    expect(source).not.toMatch(/\breset\b/);
  });

  it.each(boundaries)("%s reports to the client error endpoint, tagged with its boundary", (file) => {
    const source = readFileSync(file, "utf8");
    const group = path.basename(path.dirname(file)).match(/^\((.+)\)$/)?.[1];
    if (group) expect(source).toMatch(new RegExp(`<ErrorFallback[^>]*boundary="${group}"`));
    else expect(source).toMatch(/reportClientError\(error, \{ kind: "boundary", boundary: "global" \}\)/);
  });

  it("the shared fallback reports the error it shows", () => {
    expect(readFileSync(path.resolve(app, "../components/error-fallback.tsx"), "utf8")).toMatch(/reportClientError\(error, \{ kind: "boundary", boundary \}\)/);
  });

  it("global-error shows the digest as the reference", () => {
    expect(readFileSync(path.join(app, "global-error.tsx"), "utf8")).toMatch(/errorDigest\(error\)/);
  });
});

describe("errorDigest", () => {
  it("reads a string digest", () => {
    expect(errorDigest(Object.assign(new Error("x"), { digest: "123456" }))).toBe("123456");
  });

  it("ignores values without a usable digest", () => {
    expect(errorDigest(new Error("x"))).toBeUndefined();
    expect(errorDigest("boom")).toBeUndefined();
    expect(errorDigest(null)).toBeUndefined();
    expect(errorDigest({ digest: 42 })).toBeUndefined();
    expect(errorDigest({ digest: "" })).toBeUndefined();
  });

  it("caps the length", () => {
    expect(errorDigest({ digest: "a".repeat(500) })).toHaveLength(100);
  });
});
