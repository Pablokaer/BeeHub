import { PAGE_SIZE } from "./constants";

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
