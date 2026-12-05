import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { required } from "@/lib/invariant";

// Guards WCAG 2.4.7 / 1.4.11 (A11Y-10): keyboard focus is a solid 2px outline in --c-focus that stands
// at least 3:1 off every surface, and no component swaps it for a faint ring.
const root = path.resolve(import.meta.dirname, "../..");
const css = readFileSync(path.join(root, "src/app/globals.css"), "utf8");

function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries([...block.matchAll(/--c-([\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
}
const light = tokens(":root");
const dark = { ...light, ...tokens(':root[data-theme="dark"]') };

function luminance(hex: string) {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
function ratio(a: string, b: string) {
  const [la, lb] = [luminance(a), luminance(b)];
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("focus indicators", () => {
  it("the global :focus-visible style is a solid 2px --c-focus outline", () => {
    expect(css).toMatch(/:focus-visible \{\s*outline: 2px solid var\(--c-focus\);/);
  });

  describe.each([
    ["light", light],
    ["dark", dark],
  ])("%s theme", (_theme, t) => {
    it.each(["canvas", "surface", "sunken", "input", "accent-soft"])("--c-focus is at least 3:1 on %s", (bg) => {
      expect(t[bg], bg).toBeDefined();
      expect(ratio(required(t.focus, "focus"), required(t[bg], bg))).toBeGreaterThanOrEqual(3);
    });
  });

  // Elements with tabIndex={-1} are focus targets for scripts (headings, panels), not controls, so they may drop the outline.
  it("no component hides the focus outline or replaces it with a ring", () => {
    const hiding = /(?:^|[\s"'`])(?:peer-|group-)?focus(?:-visible|-within)?:(?:outline-none|outline-hidden|ring-)/;
    const offenders = sourceFiles(path.join(root, "src")).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) => (hiding.test(line) && !line.includes("tabIndex={-1}") ? [`${path.relative(root, file)}:${i + 1}`] : [])),
    );
    expect(offenders).toEqual([]);
  });
});
