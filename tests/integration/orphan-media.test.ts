import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { getStorage, LocalStorage } from "@/server/storage";
import { ORPHAN_MEDIA_GRACE_MS, purgeOrphanMedia } from "@/server/storage/orphans";
import { SCHEDULE } from "@/server/jobs/schedule";
import { assertOwnedMedia, storeImage } from "@/server/uploads";
import { ValidationError } from "@/server/errors";
import { syntheticPortrait } from "../fixtures/portrait";
import { createUser, resetDb } from "../helpers";

// The env module caches its values; this file controls the upload quotas through a mock.
const settings = vi.hoisted(() => ({ UPLOAD_QUOTA_MB: 0, UPLOAD_QUOTA_FILES: 0 }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/env")>();
  return { ...actual, env: () => ({ ...actual.env(), ...settings }) };
});

const NOW = new Date("2026-12-04T12:00:00.000Z");
const OLD = new Date(NOW.getTime() - ORPHAN_MEDIA_GRACE_MS - 60_000);
const RECENT = new Date(NOW.getTime() - ORPHAN_MEDIA_GRACE_MS + 60_000);
const MB = 1024 * 1024;

describe("orphan media sweep", () => {
  let dir: string;
  let storage: LocalStorage;
  beforeEach(async () => {
    await resetDb();
    dir = await mkdtemp(path.join(os.tmpdir(), "beehub-orphans-"));
    storage = new LocalStorage(dir);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  let n = 0;
  /** A MediaAsset row and its file (and its original's file when `sourceKey` is given). */
  async function asset(ownerId: string | null, createdAt: Date, sourceKey?: string) {
    const key = `2026/orphan-test-key-${String(++n).padStart(6, "0")}.webp`;
    await storage.put(key, Buffer.from(key), { contentType: "image/webp" });
    if (sourceKey) await storage.put(sourceKey, Buffer.from(sourceKey), { contentType: "image/webp" });
    await db.mediaAsset.create({ data: { key, ownerId, sourceKey: sourceKey ?? null, createdAt, mimeType: "image/webp", sizeBytes: 10 } });
    return key;
  }
  const rowExists = async (key: string) => (await db.mediaAsset.count({ where: { key } })) === 1;
  const fileExists = async (key: string) => (await storage.stat(key)) !== null;

  it("is a scheduled task", () => {
    expect(SCHEDULE.map((t) => t.name)).toContain("purge-orphan-media");
  });

  it("deletes old unattached uploads with their files and originals, and keeps everything referenced or recent", async () => {
    const owner = await createUser();
    const orphan = await asset(owner.id, OLD);
    const ownerless = await asset(null, OLD);
    const originalKey = "2026/orphan-test-original-0001.webp";
    const withOriginal = await asset(owner.id, OLD, originalKey);
    const recent = await asset(owner.id, RECENT);
    const avatar = await asset(owner.id, OLD);
    const cover = await asset(owner.id, OLD);
    const orgLogo = await asset(owner.id, OLD);
    const projectCover = await asset(owner.id, OLD);
    const gallery = await asset(owner.id, OLD);
    const postImage = await asset(owner.id, OLD);
    // A key used as another upload's original is in use.
    const usedAsOriginal = await asset(owner.id, OLD);
    const portrait = await asset(owner.id, OLD, usedAsOriginal);

    await db.profile.update({ where: { userId: owner.id }, data: { avatarKey: avatar, coverKey: cover } });
    await db.organization.create({ data: { slug: "orphan-org", name: "Org", logoKey: orgLogo } });
    await db.project.create({ data: { slug: "orphan-project", name: "Project", summary: "Test", coverKey: projectCover, createdById: owner.id, images: { create: { key: gallery } } } });
    await db.post.create({ data: { authorId: owner.id, body: "Test", images: { create: { key: postImage } } } });
    await db.profile.update({ where: { userId: owner.id }, data: { avatarKey: portrait } });

    // Small batches exercise the paging.
    const result = await purgeOrphanMedia({ now: NOW, storage, batchSize: 2 });
    expect(result).toEqual({ assets: 4, files: 5, failed: 0 });

    for (const key of [orphan, ownerless, withOriginal, originalKey, avatar]) {
      expect(await rowExists(key)).toBe(false);
      expect(await fileExists(key)).toBe(false);
    }
    for (const key of [recent, cover, orgLogo, projectCover, gallery, postImage, usedAsOriginal, portrait]) {
      expect(await rowExists(key)).toBe(true);
      expect(await fileExists(key)).toBe(true);
    }
    // The previous avatar was replaced above (by `portrait`), so it went with this run.
    expect(await purgeOrphanMedia({ now: NOW, storage })).toEqual({ assets: 0, files: 0, failed: 0 });

    // Images stop being protected once nothing shows them.
    await db.post.deleteMany({});
    expect(await purgeOrphanMedia({ now: NOW, storage })).toEqual({ assets: 1, files: 1, failed: 0 });
    expect(await rowExists(postImage)).toBe(false);
  });

  it("never sweeps an image while it is being attached", async () => {
    const owner = await createUser();
    // The attach uses the database clock, so this test uses the real one too.
    const longAgo = new Date(Date.now() - 2 * ORPHAN_MEDIA_GRACE_MS);
    const key = await asset(owner.id, longAgo);
    let attached!: () => void;
    const gate = new Promise<void>((r) => (attached = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    const attach = db.$transaction(async (tx) => {
      await assertOwnedMedia(tx, owner, [key]);
      locked();
      await gate;
      await tx.profile.update({ where: { userId: owner.id }, data: { avatarKey: key } });
    });
    await lockTaken;
    // The sweep sees an unreferenced old row, then waits on the attaching transaction's row lock.
    const sweep = purgeOrphanMedia({ storage });
    await new Promise((r) => setTimeout(r, 300));
    attached();
    await attach;
    expect(await sweep).toEqual({ assets: 0, files: 0, failed: 0 });
    expect(await rowExists(key)).toBe(true);
    expect(await fileExists(key)).toBe(true);

    // A key the sweep already deleted cannot be attached.
    const gone = await asset(owner.id, longAgo);
    await purgeOrphanMedia({ storage });
    await expect(db.$transaction((tx) => assertOwnedMedia(tx, owner, [gone]))).rejects.toThrow(/upload it again/);
  });

  it("puts a row back when its file cannot be deleted, so the next run retries it", async () => {
    const owner = await createUser();
    const failing = await asset(owner.id, OLD);
    const fine = await asset(owner.id, OLD);
    const del = vi.spyOn(storage, "delete").mockImplementation(async (key) => {
      if (key === failing) throw new Error("storage unavailable");
      await LocalStorage.prototype.delete.call(storage, key);
    });

    expect(await purgeOrphanMedia({ now: NOW, storage })).toEqual({ assets: 1, files: 1, failed: 1 });
    expect(await rowExists(failing)).toBe(true);
    expect(await fileExists(failing)).toBe(true);
    expect(await rowExists(fine)).toBe(false);
    const restored = await db.mediaAsset.findUniqueOrThrow({ where: { key: failing } });
    expect(restored).toMatchObject({ ownerId: owner.id, createdAt: OLD, sizeBytes: 10 });

    del.mockRestore();
    expect(await purgeOrphanMedia({ now: NOW, storage })).toEqual({ assets: 1, files: 1, failed: 0 });
    expect(await fileExists(failing)).toBe(false);
  });
});

describe("per-member storage quota", () => {
  beforeEach(async () => {
    await resetDb();
    settings.UPLOAD_QUOTA_MB = 0;
    settings.UPLOAD_QUOTA_FILES = 0;
  });
  afterEach(() => vi.restoreAllMocks());

  let photo: Buffer;
  const upload = async (actor: Parameters<typeof storeImage>[0]) => {
    photo ??= await syntheticPortrait();
    return storeImage(actor, new File([new Uint8Array(photo)], "me.jpg", { type: "image/jpeg" }), "avatar");
  };
  /** Bytes already used by the member, as an existing upload. */
  const used = (ownerId: string, sizeBytes: number) =>
    db.mediaAsset.create({ data: { ownerId, key: `2026/quota-test-${ownerId}.webp`, mimeType: "image/webp", sizeBytes } });

  it("rejects an upload that would exceed the quota, without keeping its file", async () => {
    const member = await createUser();
    const other = await createUser();
    const first = await upload(member);
    const size = (await db.mediaAsset.findUniqueOrThrow({ where: { key: first.key } })).sizeBytes;
    expect(size).toBeGreaterThan(100);

    settings.UPLOAD_QUOTA_MB = 1;
    await used(member.id, MB - size - 100);
    const deleted = vi.spyOn(getStorage(), "delete");
    await expect(upload(member)).rejects.toThrow(ValidationError);
    await expect(upload(member)).rejects.toThrow(/1 MB of image storage/);
    expect(deleted).toHaveBeenCalledTimes(2);
    for (const [key] of deleted.mock.calls) expect(await getStorage().stat(key)).toBeNull();
    expect(await db.mediaAsset.count({ where: { ownerId: member.id } })).toBe(2);

    // Other members have their own budget; disabling the quota lifts it.
    await expect(upload(other)).resolves.toMatchObject({ width: 400 });
    settings.UPLOAD_QUOTA_MB = 0;
    await expect(upload(member)).resolves.toMatchObject({ width: 400 });
  });

  it("rejects before processing once the member is at the quota", async () => {
    const member = await createUser();
    settings.UPLOAD_QUOTA_MB = 1;
    await used(member.id, MB);
    const put = vi.spyOn(getStorage(), "put");
    await expect(upload(member)).rejects.toThrow(/image storage/);
    expect(put).not.toHaveBeenCalled();
  });

  it("caps the number of images a member keeps", async () => {
    const member = await createUser();
    settings.UPLOAD_QUOTA_FILES = 2;
    const first = await upload(member);
    await upload(member);
    const put = vi.spyOn(getStorage(), "put");
    await expect(upload(member)).rejects.toThrow(/limit of 2 images/);
    // Rejected before the image is processed or stored.
    expect(put).not.toHaveBeenCalled();
    expect(await db.mediaAsset.count({ where: { ownerId: member.id } })).toBe(2);

    // Other members have their own count; freeing an image (as the orphan sweep does) makes room.
    await expect(upload(await createUser())).resolves.toMatchObject({ width: 400 });
    await db.mediaAsset.delete({ where: { key: first.key } });
    await expect(upload(member)).resolves.toMatchObject({ width: 400 });
  });

  it("does not let concurrent uploads overshoot the image count together", async () => {
    const member = await createUser();
    settings.UPLOAD_QUOTA_FILES = 1;
    const results = await Promise.allSettled([upload(member), upload(member), upload(member)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.mediaAsset.count({ where: { ownerId: member.id } })).toBe(1);
  });

  it("does not let concurrent uploads overshoot the quota together", async () => {
    const member = await createUser();
    const probe = await upload(await createUser());
    const size = (await db.mediaAsset.findUniqueOrThrow({ where: { key: probe.key } })).sizeBytes;
    settings.UPLOAD_QUOTA_MB = 1;
    // Room for exactly one more image.
    await used(member.id, MB - Math.floor(size * 1.5));
    const results = await Promise.allSettled([upload(member), upload(member), upload(member)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const agg = await db.mediaAsset.aggregate({ where: { ownerId: member.id }, _sum: { sizeBytes: true } });
    expect(agg._sum.sizeBytes).toBeLessThanOrEqual(MB);
  });
});
