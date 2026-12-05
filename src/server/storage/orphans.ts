import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "../db";
import { logger } from "../logger";
import { getStorage } from "./index";
import { InvalidStorageKeyError, type Storage } from "./types";
import { at } from "@/lib/invariant";

/**
 * An upload is only swept once it is this old, so a form that is still being filled in (the image is
 * uploaded first and attached when the form is saved) does not lose its image.
 */
export const ORPHAN_MEDIA_GRACE_MS = 24 * 60 * 60_000;
/** Rows examined (and deleted) per statement. */
export const ORPHAN_MEDIA_BATCH = 200;

/**
 * True for a `MediaAsset` row (alias `m`) whose key nothing shows: no profile, organization or
 * project image, project gallery image or post image, and no pixel portrait made from it
 * (`sourceKey`). Every column that holds an upload key must be listed here, or its images are swept.
 */
const UNREFERENCED = Prisma.sql`
  NOT EXISTS (SELECT 1 FROM "Profile" p WHERE p."avatarKey" = m.key OR p."coverKey" = m.key)
  AND NOT EXISTS (SELECT 1 FROM "Organization" o WHERE o."logoKey" = m.key OR o."coverKey" = m.key)
  AND NOT EXISTS (SELECT 1 FROM "Project" pr WHERE pr."logoKey" = m.key OR pr."coverKey" = m.key)
  AND NOT EXISTS (SELECT 1 FROM "ProjectImage" pi WHERE pi.key = m.key)
  AND NOT EXISTS (SELECT 1 FROM "PostImage" po WHERE po.key = m.key)
  AND NOT EXISTS (SELECT 1 FROM "MediaAsset" s WHERE s."sourceKey" = m.key)`;

type SweptRow = {
  id: string;
  ownerId: string | null;
  key: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  sourceKey: string | null;
  createdAt: Date;
};

/**
 * Deletes uploads that were never attached, or are no longer attached, to anything, once they are
 * older than the grace period: the `MediaAsset` row, its file and its private original (`sourceKey`).
 * A deleted account's uploads are erased by the deletion itself (`eraseMedia`); the images it keeps
 * for an organization or project lose their owner and are swept here once nothing shows them. Both
 * paths delete a file only when no `MediaAsset` row uses it, and deleting a missing file is not an
 * error, so they do not conflict.
 *
 * Each batch deletes the rows first, re-checking in the same statement that nothing references them
 * and that they are still old (attaching an image restarts its `createdAt` under a row lock, see
 * `assertOwnedMedia`), then deletes the files. If a file cannot be deleted (storage outage), its row is put back so the
 * next run retries it: a file is never left behind without a row. Idempotent and safe to repeat.
 */
export async function purgeOrphanMedia(options: { now?: Date; graceMs?: number; batchSize?: number; storage?: Storage } = {}) {
  const { now = new Date(), graceMs = ORPHAN_MEDIA_GRACE_MS, batchSize = ORPHAN_MEDIA_BATCH } = options;
  const storage = options.storage ?? getStorage();
  const cutoff = new Date(now.getTime() - graceMs);
  const result = { assets: 0, files: 0, failed: 0 };
  // Ascending ids, so rows put back after a failure are not picked up again in this run.
  let after = "";
  for (;;) {
    const page = await db.$queryRaw<{ id: string }[]>`
      SELECT m.id FROM "MediaAsset" m
      WHERE m.id > ${after} AND m."createdAt" < ${cutoff} AND ${UNREFERENCED}
      ORDER BY m.id LIMIT ${batchSize}`;
    if (page.length === 0) break;
    after = at(page, page.length - 1).id;
    // Re-checked in the DELETE itself, so an image attached since the SELECT is kept.
    const rows = await db.$queryRaw<SweptRow[]>`
      DELETE FROM "MediaAsset" m
      WHERE m.id IN (${Prisma.join(page.map((r) => r.id))}) AND m."createdAt" < ${cutoff} AND ${UNREFERENCED}
      RETURNING m.id, m."ownerId", m.key, m."mimeType", m."sizeBytes", m.width, m.height, m."sourceKey", m."createdAt"`;
    if (rows.length > 0) {
      const sweep = await deleteFiles(storage, rows);
      result.assets += rows.length - sweep.restored;
      result.files += sweep.files;
      result.failed += sweep.restored;
    }
    if (page.length < batchSize) break;
  }
  return result;
}

/** Deletes the files of deleted rows; rows whose files could not be deleted are put back. */
async function deleteFiles(storage: Storage, rows: SweptRow[]) {
  // An original still used by another row (it should not be, but keys are only random strings) stays.
  const sources = rows.map((r) => r.sourceKey).filter((k): k is string => !!k);
  const live = sources.length
    ? await db.mediaAsset.findMany({ where: { OR: [{ key: { in: sources } }, { sourceKey: { in: sources } }] }, select: { key: true, sourceKey: true } })
    : [];
  const keep = new Set(live.flatMap((a) => [a.key, a.sourceKey]));

  let files = 0;
  const failed: SweptRow[] = [];
  for (const row of rows) {
    try {
      for (const key of [row.key, row.sourceKey]) {
        if (!key || (key !== row.key && keep.has(key))) continue;
        await deleteFile(storage, key);
        files++;
      }
    } catch (err) {
      logger.warn("media.orphan_delete_failed", { err });
      failed.push(row);
    }
  }
  if (failed.length) await db.mediaAsset.createMany({ data: failed, skipDuplicates: true });
  return { files, restored: failed.length };
}

async function deleteFile(storage: Storage, key: string) {
  try {
    await storage.delete(key);
  } catch (err) {
    // Such a key was never written by the storage, so there is no file to delete.
    if (err instanceof InvalidStorageKeyError) return;
    throw err;
  }
}
