import "server-only";
import { db } from "../db";
import { readAll, type Storage } from "./types";
import { at } from "@/lib/invariant";

export interface MediaRef {
  key: string;
  mimeType: string;
}

export interface MigrationSummary {
  total: number;
  /** Copied, or would be copied with `dryRun`. */
  copied: number;
  /** Already in the target with the same size. */
  skipped: number;
  /** Referenced by a MediaAsset row but absent from the source. */
  missing: number;
  failed: number;
  dryRun: boolean;
}

/** Every key referenced by MediaAsset rows (including `sourceKey` originals), in batches. */
export async function* mediaAssetRefs(batchSize = 500): AsyncGenerator<MediaRef> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const rows = await db.mediaAsset.findMany({
      select: { id: true, key: true, mimeType: true, sourceKey: true },
      orderBy: { id: "asc" },
      take: batchSize,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    if (rows.length === 0) return;
    for (const row of rows) {
      for (const key of [row.key, row.sourceKey]) {
        if (key && !seen.has(key)) {
          seen.add(key);
          yield { key, mimeType: row.mimeType };
        }
      }
    }
    cursor = at(rows, rows.length - 1).id;
  }
}

/**
 * Copies media from one storage to another. Idempotent: an object already in the target with the
 * same size is skipped, so an interrupted run can simply be repeated.
 */
export async function migrateMedia(options: {
  source: Storage;
  target: Storage;
  refs: AsyncIterable<MediaRef>;
  dryRun?: boolean;
  onEvent?: (event: { key: string; result: "copied" | "skipped" | "missing" | "failed"; error?: unknown }) => void;
}): Promise<MigrationSummary> {
  const { source, target, refs, dryRun = false, onEvent } = options;
  const summary: MigrationSummary = { total: 0, copied: 0, skipped: 0, missing: 0, failed: 0, dryRun };
  for await (const ref of refs) {
    summary.total++;
    try {
      const from = await source.stat(ref.key);
      if (!from) {
        summary.missing++;
        onEvent?.({ key: ref.key, result: "missing" });
        continue;
      }
      const to = await target.stat(ref.key);
      if (to && to.size === from.size) {
        summary.skipped++;
        onEvent?.({ key: ref.key, result: "skipped" });
        continue;
      }
      if (!dryRun) {
        const object = await source.get(ref.key);
        if (!object) {
          summary.missing++;
          onEvent?.({ key: ref.key, result: "missing" });
          continue;
        }
        await target.put(ref.key, await readAll(object), { contentType: ref.mimeType || "application/octet-stream" });
      }
      summary.copied++;
      onEvent?.({ key: ref.key, result: "copied" });
    } catch (error) {
      summary.failed++;
      onEvent?.({ key: ref.key, result: "failed", error });
    }
  }
  return summary;
}
