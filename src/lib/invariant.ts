/**
 * Explicit runtime checks for values the type system cannot prove present
 * (with `noUncheckedIndexedAccess`). Use these instead of `!` assertions:
 * a broken assumption fails loudly with a message instead of crashing later.
 */

export function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Invariant failed: ${message}`);
}

/** `value`, throwing when it is null or undefined. Use where the data model guarantees it is set. */
export function required<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw new Error(`Invariant failed: ${message}`);
  return value;
}

/** `arr[i]`, throwing when the index is out of range. Use where the index is provably in range. */
export function at<T>(arr: ArrayLike<T>, i: number): T {
  const value = arr[i];
  if (value === undefined) throw new Error(`Invariant failed: index ${i} out of range (length ${arr.length})`);
  return value;
}
