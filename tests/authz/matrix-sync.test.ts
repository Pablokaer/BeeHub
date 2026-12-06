import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MATRIX } from "./matrix";
import { parseMatrix } from "./parse-matrix";
import { interpretCell } from "./cells";
import { FINDING_ISSUES } from "./findings";

const doc = readFileSync(path.resolve(import.meta.dirname, "../../docs/security/authz-matrix.md"), "utf8");

describe("authorization matrix data", () => {
  it("matches docs/security/authz-matrix.md (run `npx tsx tests/authz/generate-matrix.ts` after editing it)", () => {
    expect(MATRIX).toEqual(parseMatrix(doc));
  });

  it("has every row of §1–§19 with unique ids", () => {
    const ids = MATRIX.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Floors, not exact counts: rows may be added freely (parallel PRs no longer collide on a number),
    // and the toEqual check above already keeps this file in sync with the doc. Lower a floor only when
    // a row is removed on purpose, in the same PR, with the reason in its description.
    expect(ids.length).toBeGreaterThanOrEqual(238);
    expect(MATRIX.reduce((n, r) => n + r.subjects.length, 0)).toBeGreaterThanOrEqual(1373);
  });

  it("links every referenced finding to a tracking issue", () => {
    for (const r of MATRIX) for (const f of r.findings) expect(FINDING_ISSUES[f], `${r.id} ${f}`).toBeDefined();
  });
});

describe("cell interpretation", () => {
  it.each([
    ["A", { kind: "code", code: "A", known: false }],
    ["401", { kind: "code", code: "401", known: false }],
    ["N (silently ignored)", { kind: "code", code: "N", known: false }],
    ["A*", { kind: "code", code: "A", known: true }],
    ["A* (NE)", { kind: "code", code: "A", known: true }],
    ["NE", { kind: "code", code: "A", known: true }],
    ["N (F-07)", { kind: "code", code: "N", known: true }],
    ["A (UNV: V)", { kind: "code", code: "A", known: false, unv: { code: "V", known: false } }],
    ["A (UNV: A*)", { kind: "code", code: "A", known: false, unv: { code: "A", known: true } }],
    ["A (even when blocked)", { kind: "code", code: "A", known: false }],
    ["R (name + avatar only)", { kind: "code", code: "R", known: false }],
    ["—", { kind: "na" }],
    ["— (rows deleted on block)", { kind: "na" }],
    ["A only if connected / application relation / shared project or org", { kind: "custom" }],
    ["D unless `Bearer CRON_SECRET`", { kind: "custom" }],
    ["mostly A* (see §20)", { kind: "custom" }],
    ["if `searchable`", { kind: "custom" }],
  ])("%s", (raw, expected) => {
    expect(interpretCell(raw)).toEqual(expected);
  });
});
