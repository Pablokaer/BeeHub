import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { LocalStorage, readAll } from "@/server/storage";
import { mediaAssetRefs, migrateMedia } from "@/server/storage/migrate";
import { createUser, resetDb } from "../helpers";

describe("media migration between storages", () => {
  let dir: string;
  let source: LocalStorage;
  let target: LocalStorage;
  beforeEach(async () => {
    await resetDb();
    dir = await mkdtemp(path.join(os.tmpdir(), "beehub-migrate-"));
    source = new LocalStorage(path.join(dir, "local"));
    target = new LocalStorage(path.join(dir, "bucket"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const asset = async (ownerId: string, key: string, sourceKey?: string) =>
    db.mediaAsset.create({ data: { ownerId, key, sourceKey: sourceKey ?? null, mimeType: "image/webp", sizeBytes: 1 } });

  it("copies referenced files once, skips copies of the same size and reports missing files", async () => {
    const owner = await createUser();
    await source.put("2026/aaaaaaaaaaaaaaaaaaaaaa.webp", Buffer.from("one"), { contentType: "image/webp" });
    await source.put("2026/bbbbbbbbbbbbbbbbbbbbbb.webp", Buffer.from("two"), { contentType: "image/webp" });
    await source.put("2026/original-photo-key-0001.webp", Buffer.from("orig"), { contentType: "image/webp" });
    await source.put("2026/unreferenced-key-000000001.webp", Buffer.from("stray"), { contentType: "image/webp" });
    await asset(owner.id, "2026/aaaaaaaaaaaaaaaaaaaaaa.webp");
    await asset(owner.id, "2026/bbbbbbbbbbbbbbbbbbbbbb.webp", "2026/original-photo-key-0001.webp");
    await asset(owner.id, "2026/gone-from-disk-key-00001.webp");
    // A partial earlier copy (different size) is copied again.
    await target.put("2026/bbbbbbbbbbbbbbbbbbbbbb.webp", Buffer.from("t"), { contentType: "image/webp" });

    const dry = await migrateMedia({ source, target, refs: mediaAssetRefs(2), dryRun: true });
    expect(dry).toEqual({ total: 4, copied: 3, skipped: 0, missing: 1, failed: 0, dryRun: true });
    expect(await target.stat("2026/aaaaaaaaaaaaaaaaaaaaaa.webp")).toBeNull();

    const run = await migrateMedia({ source, target, refs: mediaAssetRefs(2) });
    expect(run).toEqual({ total: 4, copied: 3, skipped: 0, missing: 1, failed: 0, dryRun: false });
    expect((await readAll((await target.get("2026/bbbbbbbbbbbbbbbbbbbbbb.webp"))!)).toString()).toBe("two");
    expect((await readAll((await target.get("2026/original-photo-key-0001.webp"))!)).toString()).toBe("orig");
    expect(await target.stat("2026/unreferenced-key-000000001.webp")).toBeNull();

    const again = await migrateMedia({ source, target, refs: mediaAssetRefs() });
    expect(again).toEqual({ total: 4, copied: 0, skipped: 3, missing: 1, failed: 0, dryRun: false });
  });

  it("counts failures and keeps going", async () => {
    const owner = await createUser();
    await asset(owner.id, "2026/aaaaaaaaaaaaaaaaaaaaaa.webp");
    await asset(owner.id, "../outside.webp");
    await source.put("2026/aaaaaaaaaaaaaaaaaaaaaa.webp", Buffer.from("one"), { contentType: "image/webp" });
    const events: string[] = [];
    const run = await migrateMedia({ source, target, refs: mediaAssetRefs(), onEvent: (e) => events.push(`${e.result} ${e.key}`) });
    expect(run).toMatchObject({ total: 2, copied: 1, failed: 1 });
    expect(events).toContain("failed ../outside.webp");
  });
});
