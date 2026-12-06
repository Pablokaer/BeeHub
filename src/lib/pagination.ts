import { PAGE_SIZE } from "./constants";
import type { Formatter, PluralForms } from "./format";

/**
 * Result count for a has-more page, without an exact total: the rows up to the end of this
 * page, with "+" when another page exists ("20+ results" on page 1, "40+" on page 2). The
 * exact figure is only shown on the last page, where it is known for free.
 */
export function resultCountLabel(p: { page: number; items: unknown[]; hasMore: boolean }, singular: string, plural: string) {
  if (p.items.length === 0) return `No ${plural}`;
  const n = (p.page - 1) * PAGE_SIZE + p.items.length;
  return p.hasMore ? `${n}+ ${plural}` : `${n} ${n === 1 ? singular : plural}`;
}

/**
 * `resultCountLabel` in a locale: `words.none` for an empty page, `words.more` ("{count}+ results") when
 * another page exists, else the exact count with its plural form (`#` is the number).
 */
export function resultCountText(
  p: { page: number; items: unknown[]; hasMore: boolean },
  words: { none: string; some: PluralForms; more: string },
  fmt: Pick<Formatter, "count" | "number">,
) {
  if (p.items.length === 0) return words.none;
  const n = (p.page - 1) * PAGE_SIZE + p.items.length;
  return p.hasMore ? words.more.replace("{count}", fmt.number(n)) : fmt.count(n, words.some);
}
