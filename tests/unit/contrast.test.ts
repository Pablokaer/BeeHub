import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { required } from "@/lib/invariant";

// Guards WCAG 1.4.3 on the palette itself: every text token on every surface it is painted on, in both themes.
const css = readFileSync(path.resolve(import.meta.dirname, "../../src/app/globals.css"), "utf8");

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

const text = ["ink", "ink-2", "muted", "accent", "signal", "danger", "success", "warn"];
const surfaces = ["canvas", "surface", "sunken", "input", "accent-soft"];
const pairs: [string, string][] = [
  ...text.flatMap((fg) => surfaces.map((bg): [string, string] => [fg, bg])),
  ["accent-ink", "accent"], // own message bubbles, their timestamps and the selection
  ["surface", "signal"], // rail badge and signal button
  ["signal", "signal-soft"],
  ["danger", "danger-soft"],
  ["success", "success-soft"],
  ["warn", "warn-soft"],
  ["header-ink", "header"],
  ["header-badge-ink", "header-badge"], // header bell badge
];

describe.each([
  ["light", light],
  ["dark", dark],
])("%s theme", (_theme, t) => {
  it.each(pairs)("%s on %s is at least 4.5:1", (fg, bg) => {
    expect(t[fg], fg).toBeDefined();
    expect(t[bg], bg).toBeDefined();
    expect(ratio(required(t[fg], fg), required(t[bg], bg))).toBeGreaterThanOrEqual(4.5);
  });

  it("field placeholders (opaque muted) are at least 4.5:1 on the field backgrounds", () => {
    for (const bg of ["surface", "input"]) expect(ratio(required(t.muted, "muted"), required(t[bg], bg)), bg).toBeGreaterThanOrEqual(4.5);
  });

  it("the header badge stands at least 3:1 off the header", () => {
    expect(ratio(required(t["header-badge"], "header-badge"), required(t.header, "header"))).toBeGreaterThanOrEqual(3);
  });
});
