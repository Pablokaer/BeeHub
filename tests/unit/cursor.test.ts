import { describe, expect, it } from "vitest";
import { cursorOrderBy, decodeCursor, encodeCursor, seekWhere, type CursorSort } from "@/lib/cursor";

const recent: CursorSort = { tag: "t:recent", keys: [{ field: "updatedAt", dir: "desc", type: "date" }, { field: "id", dir: "desc", type: "string" }] };
const byName: CursorSort = { tag: "t:name", keys: [{ field: "name", dir: "asc", type: "string" }, { field: "id", dir: "asc", type: "string" }] };
const deadline: CursorSort = {
  tag: "t:deadline",
  keys: [
    { field: "deadline", dir: "asc", type: "date", nulls: "last" },
    { field: "publishedAt", dir: "desc", type: "date", nulls: "first" },
    { field: "id", dir: "desc", type: "string" },
  ],
};
const match: CursorSort = {
  tag: "t:match",
  keys: [
    { field: "score", dir: "desc", type: "int" },
    { field: "publishedAt", dir: "desc", type: "date", nulls: "last" },
    { field: "id", dir: "desc", type: "string" },
  ],
};
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

describe("keyset cursors", () => {
  it("round-trips dates, strings and nulls", () => {
    const at = new Date("2026-03-04T05:06:07.089Z");
    const c = encodeCursor(recent, 2, { updatedAt: at, id: "cm123", other: "ignored" });
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(recent, c)).toEqual({ page: 2, values: [at, "cm123"] });

    const n = encodeCursor(byName, 7, { name: "Ação & “quotes”", id: "x" });
    expect(decodeCursor(byName, n)).toEqual({ page: 7, values: ["Ação & “quotes”", "x"] });

    const d = encodeCursor(deadline, 3, { deadline: null, publishedAt: null, id: "y" });
    expect(decodeCursor(deadline, d)).toEqual({ page: 3, values: [null, null, "y"] });
  });

  it("treats missing, malformed or tampered cursors as the first page", () => {
    const good = encodeCursor(recent, 2, { updatedAt: new Date(0), id: "a" });
    const bad = [
      undefined,
      "",
      "not base64!",
      "x".repeat(2000),
      Buffer.from("not json").toString("base64url"),
      b64(null),
      b64([1, 2]),
      b64({ s: "t:recent", p: 2 }), // no keys
      b64({ s: "t:recent", p: 1, k: [0, "a"] }), // page 1 never has a cursor
      b64({ s: "t:recent", p: 2.5, k: [0, "a"] }),
      b64({ s: "t:recent", p: "2", k: [0, "a"] }),
      b64({ s: "t:recent", p: 2, k: [0] }), // wrong arity
      b64({ s: "t:recent", p: 2, k: ["2026-01-01", "a"] }), // date must be epoch ms
      b64({ s: "t:recent", p: 2, k: [1e20, "a"] }), // out of Date range
      b64({ s: "t:recent", p: 2, k: [0, null] }), // id is never null
      b64({ s: "t:recent", p: 2, k: [null, "a"] }), // non-nullable key
      b64({ s: "t:recent", p: 2, k: [0, ""] }),
      b64({ s: "t:recent", p: 2, k: [0, { $gt: "" }] }),
      good.slice(0, -3) + "AAA",
      b64({ s: "t:recent", p: 2, k: [-62167219200000, "a"] }), // year 0
      b64({ s: "t:recent", p: 2, k: [Date.UTC(-1200, 0, 1), "a"] }), // negative year
      b64({ s: "t:recent", p: 2, k: [Date.UTC(10000, 0, 1), "a"] }), // year 10000
      b64({ s: "t:recent", p: 2, k: [0, "\u0000"] }), // NUL fails in Postgres (22021)
      b64({ s: "t:recent", p: 2, k: [0, "AbC"] }), // ids are lowercase cuids
      b64({ s: "t:recent", p: 2, k: [0, "a-b"] }),
      b64({ s: "t:recent", p: 2, k: [0, "a".repeat(65)] }),
      b64({ s: "t:name", p: 2, k: ["Bee\u0000", "a"] }),
      b64({ s: "t:name", p: 2, k: ["Bee\nHive", "a"] }),
      b64({ s: "t:name", p: 2, k: ["Bee\u007f", "a"] }),
    ];
    for (const c of bad) expect(decodeCursor(recent, c) ?? decodeCursor(byName, c)).toBeNull();
    // 0001-01-01 and 9999-12-31 are the edges that still decode (Date.UTC maps years 0-99 to 19xx).
    expect(decodeCursor(recent, b64({ s: "t:recent", p: 2, k: [-62135596800000, "a"] }))).not.toBeNull();
    expect(decodeCursor(recent, b64({ s: "t:recent", p: 2, k: [Date.UTC(9999, 11, 31), "a"] }))).not.toBeNull();
  });

  it("round-trips integer keys and rejects anything else", () => {
    const at = new Date(1000);
    const c = encodeCursor(match, 2, { score: 87, publishedAt: at, id: "cm1" });
    expect(decodeCursor(match, c)).toEqual({ page: 2, values: [87, at, "cm1"] });
    expect(decodeCursor(match, encodeCursor(match, 3, { score: 0, publishedAt: null, id: "cm2" }))).toEqual({ page: 3, values: [0, null, "cm2"] });
    for (const score of ["87", 8.5, null, 2 ** 31, -(2 ** 31) - 1, 1e300, { $gt: 0 }]) {
      expect(decodeCursor(match, b64({ s: "t:match", p: 2, k: [score, 0, "a"] }))).toBeNull();
    }
    expect(decodeCursor(match, b64({ s: "t:match", p: 2, k: [-5, 0, "a"] }))?.values[0]).toBe(-5);
  });

  it("seeks past an integer score, then the publish date (nulls last), then the id", () => {
    const p = new Date(1000);
    expect(seekWhere(match, [50, p, "m"])).toEqual({
      AND: [
        { score: { lte: 50 } },
        {
          OR: [
            { score: { lt: 50 } },
            { score: 50, publishedAt: { lt: p } },
            { score: 50, publishedAt: null },
            { score: 50, publishedAt: p, id: { lt: "m" } },
          ],
        },
      ],
    });
  });

  it("ignores a cursor minted for another sort", () => {
    const c = encodeCursor(recent, 2, { updatedAt: new Date(0), id: "a" });
    expect(decodeCursor(recent, c)).not.toBeNull();
    expect(decodeCursor(byName, c)).toBeNull();
    expect(decodeCursor({ ...recent, tag: "other:recent" }, c)).toBeNull();
  });

  it("orders by every key with the id tiebreak and explicit nulls", () => {
    expect(cursorOrderBy(recent)).toEqual([{ updatedAt: "desc" }, { id: "desc" }]);
    expect(cursorOrderBy(deadline)).toEqual([{ deadline: { sort: "asc", nulls: "last" } }, { publishedAt: { sort: "desc", nulls: "first" } }, { id: "desc" }]);
  });

  it("seeks strictly past the cursor row", () => {
    const t = new Date(1000);
    expect(seekWhere(recent, [t, "m"])).toEqual({ AND: [{ updatedAt: { lte: t } }, { OR: [{ updatedAt: { lt: t } }, { updatedAt: t, id: { lt: "m" } }] }] });
    expect(seekWhere(byName, ["Bee", "m"])).toEqual({ AND: [{ name: { gte: "Bee" } }, { OR: [{ name: { gt: "Bee" } }, { name: "Bee", id: { gt: "m" } }] }] });
  });

  it("places null deadlines and publish dates as the orderBy does", () => {
    const d = new Date(5000);
    const p = new Date(1000);
    // Cursor on a dated row: later deadlines, then every undated row, then ties on the deadline.
    expect(seekWhere(deadline, [d, p, "m"])).toEqual({
      OR: [
        { deadline: { gt: d } },
        { deadline: null },
        { deadline: d, publishedAt: { lt: p } },
        { deadline: d, id: { lt: "m" }, publishedAt: p },
      ],
    });
    // Cursor on an undated, unpublished row: only undated rows remain, published ones after the nulls.
    expect(seekWhere(deadline, [null, null, "m"])).toEqual({
      OR: [
        { deadline: null, publishedAt: { not: null } },
        { deadline: null, publishedAt: null, id: { lt: "m" } },
      ],
    });
  });
});
