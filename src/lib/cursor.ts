/**
 * Opaque keyset cursors for listings (PERF-12). A cursor is base64url JSON naming the sort it
 * belongs to, the page it leads to (only for the "40+ results" label) and the sort-key values
 * of the last row shown. The next page seeks past those values instead of using OFFSET, so it
 * costs the same at any depth and does not shift when new rows arrive.
 *
 * A cursor is untrusted input: anything malformed, or minted for another sort, decodes to
 * null and the listing shows its first page.
 */

export type CursorKey = {
  field: string;
  dir: "asc" | "desc";
  /** "int": a whole number such as a match score (|n| up to 2^31). */
  type: "date" | "string" | "int";
  /** Nullable columns sort their nulls explicitly; the seek predicate must agree with orderBy. */
  nulls?: "first" | "last";
};

/** One sort order. `tag` binds cursors to it; the last key must be the unique `id` tiebreak. */
export type CursorSort = { tag: string; keys: readonly CursorKey[] };

export type CursorValue = Date | string | number | null;

/** Longest raw cursor accepted; real cursors are far shorter. */
export const MAX_CURSOR_LENGTH = 1024;
const MAX_STRING = 400;
const MAX_PAGE = 100_000;
const MAX_INT = 2_147_483_647;
/** Row ids are Prisma cuids (lowercase letters and digits). */
const ID = /^[a-z0-9]{1,64}$/;
// Postgres rejects NUL in text (22021); no other control character belongs in a sort key either.
const CONTROL = /[\u0000-\u001f\u007f]/;

type Payload = { s: string; p: number; k: (number | string | null)[] };

/** Prisma orderBy for a sort: the keys in order, nullable ones with their nulls placement. */
export function cursorOrderBy(sort: CursorSort) {
  return sort.keys.map((k) => ({ [k.field]: k.nulls ? { sort: k.dir, nulls: k.nulls } : k.dir }));
}

/** Cursor that leads to page `page`, positioned after `row` (the last row of the previous page). */
export function encodeCursor(sort: CursorSort, page: number, row: Record<string, unknown>): string {
  const k = sort.keys.map((key) => {
    const v = row[key.field];
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return v.getTime();
    return key.type === "int" ? Number(v) : String(v);
  });
  const payload: Payload = { s: sort.tag, p: page, k };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** The page number and key values of a cursor, or null when it is missing, malformed or for another sort. */
export function decodeCursor(sort: CursorSort, raw: string | undefined | null): { page: number; values: CursorValue[] } | null {
  if (!raw || raw.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const { s, p, k } = parsed as Record<string, unknown>;
  if (s !== sort.tag) return null;
  if (typeof p !== "number" || !Number.isInteger(p) || p < 2 || p > MAX_PAGE) return null;
  if (!Array.isArray(k) || k.length !== sort.keys.length) return null;
  const values: CursorValue[] = [];
  for (const [i, key] of sort.keys.entries()) {
    const v: unknown = k[i];
    if (v === null) {
      if (!key.nulls) return null;
      values.push(null);
    } else if (key.type === "date") {
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      const d = new Date(v);
      // Years outside 1..9999 are valid JS dates but the pg adapter sends them as "0000-…"/"-1200-…", which Postgres rejects.
      if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1 || d.getUTCFullYear() > 9999) return null;
      values.push(d);
    } else if (key.type === "int") {
      // Postgres INTEGER range, so a tampered value cannot overflow the comparison.
      if (typeof v !== "number" || !Number.isInteger(v) || Math.abs(v) > MAX_INT) return null;
      values.push(v);
    } else {
      if (typeof v !== "string" || v.length === 0 || v.length > MAX_STRING || CONTROL.test(v)) return null;
      if (key.field === "id" && !ID.test(v)) return null;
      values.push(v);
    }
  }
  return { page: p, values };
}

/**
 * Prisma where that keeps only rows sorting strictly after the cursor row:
 * OR over each key i of (keys before i equal) AND (key i after its value), with nulls placed as
 * in orderBy. A plain range bound on the leading key is added when possible so Postgres can use
 * it as an index condition (Prisma cannot express a row comparison).
 */
export function seekWhere(sort: CursorSort, values: CursorValue[]): Record<string, unknown> {
  const or: Record<string, unknown>[] = [];
  sort.keys.forEach((key, i) => {
    const eq = Object.fromEntries(sort.keys.slice(0, i).map((prev, j) => [prev.field, values[j]]));
    const v = values[i];
    if (v === null) {
      // NULLS LAST: nothing but other nulls follows a null, and the later keys order those.
      // NULLS FIRST: every non-null value follows.
      if (key.nulls === "first") or.push({ ...eq, [key.field]: { not: null } });
      return;
    }
    or.push({ ...eq, [key.field]: key.dir === "asc" ? { gt: v } : { lt: v } });
    if (key.nulls === "last") or.push({ ...eq, [key.field]: null });
  });
  const lead = sort.keys[0];
  const v0 = values[0];
  if (lead && v0 !== null && lead.nulls !== "last") {
    return { AND: [{ [lead.field]: lead.dir === "asc" ? { gte: v0 } : { lte: v0 } }, { OR: or }] };
  }
  return { OR: or };
}
