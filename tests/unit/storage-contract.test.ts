import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CreateBucketCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import { InvalidStorageKeyError, LocalStorage, readAll, S3Storage, type Storage } from "@/server/storage";

/**
 * Behaviour every Storage implementation must share. Runs against LocalStorage always, and against
 * S3Storage when S3_TEST_ENDPOINT points at an S3-compatible server (MinIO in CI).
 */
function storageContract(name: string, setup: () => Promise<{ storage: Storage; prefix: string; cleanup: () => Promise<void> }>) {
  describe(`Storage contract: ${name}`, () => {
    let storage: Storage;
    let prefix: string;
    let cleanup: () => Promise<void>;
    beforeAll(async () => ({ storage, prefix, cleanup } = await setup()));
    afterAll(async () => cleanup?.());

    const k = (name: string) => `${prefix}/${name}`;

    it("stores and streams back the exact bytes with their size", async () => {
      const body = Buffer.from(Array.from({ length: 70_000 }, (_, i) => i % 251));
      await storage.put(k("a.webp"), body, { contentType: "image/webp" });
      const object = await storage.get(k("a.webp"));
      expect(object).not.toBeNull();
      expect(object!.size).toBe(body.length);
      expect((await readAll(object!)).equals(body)).toBe(true);
      expect(await storage.stat(k("a.webp"))).toEqual({ size: body.length });
    });

    it("returns null for missing objects and treats deleting them as a no-op", async () => {
      expect(await storage.get(k("missing.webp"))).toBeNull();
      expect(await storage.stat(k("missing.webp"))).toBeNull();
      await expect(storage.delete(k("missing.webp"))).resolves.toBeUndefined();
    });

    it("overwrites and deletes", async () => {
      await storage.put(k("b.webp"), Buffer.from("first"), { contentType: "image/webp" });
      await storage.put(k("b.webp"), Buffer.from("second!"), { contentType: "image/webp" });
      expect((await readAll((await storage.get(k("b.webp")))!)).toString()).toBe("second!");
      await storage.delete(k("b.webp"));
      expect(await storage.get(k("b.webp"))).toBeNull();
      expect(await storage.stat(k("b.webp"))).toBeNull();
    });

    it("rejects unsafe keys in every method", async () => {
      for (const bad of ["../escape.webp", `${prefix}/../../escape.webp`, "/abs.webp", "a//b.webp", "a\\b.webp", ".hidden", "", "a/./b"]) {
        await expect(storage.put(bad, Buffer.from("x"), { contentType: "image/webp" }), bad).rejects.toBeInstanceOf(InvalidStorageKeyError);
        await expect(storage.get(bad), bad).rejects.toBeInstanceOf(InvalidStorageKeyError);
        await expect(storage.stat(bad), bad).rejects.toBeInstanceOf(InvalidStorageKeyError);
        await expect(storage.delete(bad), bad).rejects.toBeInstanceOf(InvalidStorageKeyError);
      }
    });
  });
}

storageContract("LocalStorage", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "beehub-storage-"));
  return { storage: new LocalStorage(dir), prefix: "2026", cleanup: () => rm(dir, { recursive: true, force: true }) };
});

const endpoint = process.env.S3_TEST_ENDPOINT;
if (!endpoint && process.env.S3_TEST_REQUIRED) {
  throw new Error("S3_TEST_REQUIRED is set but S3_TEST_ENDPOINT is not: the S3 contract tests would be skipped");
}

describe.skipIf(!endpoint)("S3Storage (S3_TEST_ENDPOINT)", () => {
  storageContract("S3Storage", async () => {
    const storage = new S3Storage({
      bucket: process.env.S3_TEST_BUCKET || "beehub-test",
      region: process.env.S3_TEST_REGION || "us-east-1",
      endpoint,
      forcePathStyle: true,
      accessKeyId: process.env.S3_TEST_ACCESS_KEY_ID || "minioadmin",
      secretAccessKey: process.env.S3_TEST_SECRET_ACCESS_KEY || "minioadmin",
    });
    // Create the bucket on a fresh local MinIO; CI creates it beforehand.
    try {
      await storage.client.send(new HeadBucketCommand({ Bucket: storage.bucket }));
    } catch {
      await storage.client.send(new CreateBucketCommand({ Bucket: storage.bucket }));
    }
    // Each run writes under its own prefix and removes what it wrote.
    const prefix = `contract-test/${randomUUID()}`;
    const cleanup = async () => {
      for (const name of ["a.webp", "b.webp"]) await storage.delete(`${prefix}/${name}`);
      storage.client.destroy();
    };
    return { storage, prefix, cleanup };
  });
});
