import "server-only";
import sharp, { type Metadata } from "sharp";
import { Prisma } from "@/generated/prisma/client";
import { db, type Tx } from "./db";
import { env } from "./env";
import { ForbiddenError, ValidationError } from "./errors";
import { randomToken } from "./security/crypto";
import { rateLimit } from "./security/rate-limit";
import { getStorage, readAll, type StoredObject } from "./storage";
import type { Actor } from "./auth/types";
import { assertNotDeletedUnderLock } from "./auth/erasure";

export type UploadPurpose = "avatar" | "cover" | "logo" | "gallery" | "post";

const SIZES: Record<UploadPurpose, { width: number; height?: number; fit: "cover" | "inside" }> = {
  avatar: { width: 400, height: 400, fit: "cover" },
  logo: { width: 400, height: 400, fit: "cover" },
  cover: { width: 1600, height: 400, fit: "cover" },
  gallery: { width: 1600, height: 1200, fit: "inside" },
  post: { width: 1600, height: 1600, fit: "inside" },
};

/** Namespace of the per-member upload quota lock (`pg_advisory_xact_lock(namespace, hashtext(userId))`). */
const UPLOAD_QUOTA_LOCK = 0x4d454431; // "MED1"
/** Room for the multipart boundaries, part headers and the `purpose` field around the image itself. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp", "gif"]);
const KEY_RE = /^\d{4}\/[A-Za-z0-9_-]{20,}(?:\.px)?\.webp$/;

/** Largest upload request body accepted (`/api/uploads` rejects bigger ones before parsing them). */
export function uploadBodyLimitBytes() {
  return env().UPLOAD_MAX_MB * 1024 * 1024 + MULTIPART_OVERHEAD_BYTES;
}

export function uploadTooLargeMessage() {
  return `Images must be smaller than ${env().UPLOAD_MAX_MB} MB.`;
}

/**
 * Validates and re-encodes an uploaded image. The original bytes are never stored:
 * the image is decoded (which rejects non-images regardless of the declared type),
 * resized, stripped of metadata (EXIF/GPS) and saved as WebP under a random key.
 */
export async function storeImage(actor: Actor, file: File, purpose: UploadPurpose) {
  await rateLimit("upload", actor.id);
  const maxBytes = env().UPLOAD_MAX_MB * 1024 * 1024;
  if (!file || typeof file.arrayBuffer !== "function" || file.size === 0) throw new ValidationError("Choose an image to upload.");
  if (file.size > maxBytes) throw new ValidationError(uploadTooLargeMessage());
  // Checked before the image is decoded too, so a member at the limit costs no image processing.
  await assertWithinQuota(db, actor.id, 0);
  const input = Buffer.from(await file.arrayBuffer());

  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: 40_000_000 }).metadata();
  } catch {
    throw new ValidationError("That file isn't a supported image (JPEG, PNG, WebP or GIF).");
  }
  if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) throw new ValidationError("Use a JPEG, PNG, WebP or GIF image.");

  const size = SIZES[purpose];
  const output = await sharp(input, { limitInputPixels: 40_000_000, animated: false })
    .rotate()
    .resize({ width: size.width, height: size.height, fit: size.fit, withoutEnlargement: size.fit === "inside" })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true });

  const key = newKey();
  await getStorage().put(key, output.data, { contentType: "image/webp" });
  try {
    await db.$transaction(async (tx) => {
      // An account deleted meanwhile must not get a file its erasure no longer sees.
      await assertNotDeletedUnderLock(tx, actor.id);
      // Serializes the member's uploads, so concurrent ones cannot overshoot the quota together.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${UPLOAD_QUOTA_LOCK}::int, hashtext(${actor.id}))`;
      await assertWithinQuota(tx, actor.id, output.info.size);
      await tx.mediaAsset.create({
        data: { ownerId: actor.id, key, mimeType: "image/webp", sizeBytes: output.info.size, width: output.info.width, height: output.info.height },
      });
    });
  } catch (e) {
    await getStorage().delete(key).catch(() => {});
    throw e;
  }
  return { key, width: output.info.width, height: output.info.height };
}

/** Image storage the member's uploads take (attached or not), as counted by the quota. */
async function storageUsed(client: Tx, userId: string): Promise<{ bytes: number; files: number }> {
  const agg = await client.mediaAsset.aggregate({ where: { ownerId: userId }, _sum: { sizeBytes: true }, _count: { _all: true } });
  return { bytes: agg._sum.sizeBytes ?? 0, files: agg._count._all };
}

/**
 * Rejects an upload of `addBytes` that would take the member past UPLOAD_QUOTA_MB or
 * UPLOAD_QUOTA_FILES (0: no limit). `addBytes` 0 checks whether there is any room left.
 * Uploads that end up unused stop counting once the orphan sweep deletes them (src/server/storage/orphans.ts).
 */
async function assertWithinQuota(client: Tx, userId: string, addBytes: number) {
  const { UPLOAD_QUOTA_MB: quotaMb, UPLOAD_QUOTA_FILES: quotaFiles } = env();
  if (quotaMb <= 0 && quotaFiles <= 0) return;
  const used = await storageUsed(client, userId);
  const limit = quotaMb * 1024 * 1024;
  if (quotaMb > 0 && (addBytes === 0 ? used.bytes >= limit : used.bytes + addBytes > limit)) {
    throw new ValidationError(`You have used your ${quotaMb} MB of image storage. Images you replaced or removed are freed within a day.`);
  }
  if (quotaFiles > 0 && used.files >= quotaFiles) {
    throw new ValidationError(`You have reached the limit of ${quotaFiles} images. Images you replaced or removed are freed within a day.`);
  }
}

function newKey() {
  return `${new Date().getUTCFullYear()}/${randomToken(18)}.webp`;
}

/**
 * Ensures media keys referenced by a form were uploaded by the same user. Call it inside the
 * transaction that attaches them: it also restarts their orphan grace period (`createdAt`), with a
 * row lock held until commit, so the orphan sweep cannot delete an image while it is being attached
 * (the sweep's DELETE waits for the lock, then sees a fresh `createdAt`), and a key the sweep has
 * already deleted is reported as missing.
 */
export async function assertOwnedMedia(tx: Tx, actor: Actor, keys: (string | null | undefined)[]) {
  const list = [...new Set(keys.filter((k): k is string => !!k))];
  if (list.length === 0) return;
  const rows = await tx.$queryRaw<{ key: string; ownerId: string | null }[]>`
    UPDATE "MediaAsset" SET "createdAt" = now() WHERE key IN (${Prisma.join(list)}) RETURNING key, "ownerId"`;
  for (const k of list) {
    const row = rows.find((r) => r.key === k);
    if (!row) throw new ValidationError("An uploaded image could not be found. Please upload it again.");
    if (row.ownerId !== actor.id) throw new ForbiddenError("You can only use images you uploaded.");
  }
}

/**
 * Opens a stored file for streaming; returns null for unknown or malformed keys. Only keys this
 * module generates are accepted, and the storage rejects path traversal on top of that.
 * Callers must authorize the read first (`canReadMedia`).
 */
export async function openMedia(key: string): Promise<StoredObject | null> {
  if (!KEY_RE.test(key)) return null;
  return getStorage().get(key);
}

/** Size of a stored file without opening it (for HEAD); null for unknown or malformed keys. */
export async function statMedia(key: string): Promise<{ size: number } | null> {
  if (!KEY_RE.test(key)) return null;
  return getStorage().stat(key);
}

/** Reads a whole stored file (see `openMedia`). */
export async function readMedia(key: string): Promise<Buffer | null> {
  const object = await openMedia(key);
  return object ? readAll(object) : null;
}
