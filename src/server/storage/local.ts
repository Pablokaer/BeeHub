import { createReadStream } from "node:fs";
import { mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { assertSafeKey, InvalidStorageKeyError, type Storage, type StoredObject } from "./types";

/**
 * Files under a local directory (`UPLOAD_DIR`). Suitable for development and single-instance
 * deployments with a persistent volume; several instances need a shared volume or S3Storage.
 */
export class LocalStorage implements Storage {
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /** Absolute path of a key, guaranteed to stay inside the root. */
  private resolve(key: string): string {
    assertSafeKey(key);
    const full = path.resolve(this.root, ...key.split("/"));
    if (!full.startsWith(this.root + path.sep)) throw new InvalidStorageKeyError(key);
    return full;
  }

  // The content type is not kept on disk: /api/media sets it when serving.
  async put(key: string, body: Buffer, _options?: { contentType: string }): Promise<void> {
    const full = this.resolve(key);
    await mkdir(path.dirname(full), { recursive: true });
    // Write then rename, so a concurrent reader never sees a half-written file.
    const tmp = `${full}.${randomUUID()}.tmp`;
    await writeFile(tmp, body);
    try {
      await rename(tmp, full);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      throw e;
    }
  }

  async get(key: string): Promise<StoredObject | null> {
    const full = this.resolve(key);
    const info = await this.statPath(full);
    if (!info) return null;
    const stream = createReadStream(full);
    return { body: Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, size: info.size };
  }

  async delete(key: string): Promise<void> {
    const full = this.resolve(key);
    try {
      await unlink(full);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }

  async stat(key: string): Promise<{ size: number } | null> {
    return this.statPath(this.resolve(key));
  }

  private async statPath(full: string): Promise<{ size: number } | null> {
    try {
      const info = await stat(full);
      return info.isFile() ? { size: info.size } : null;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw e;
    }
  }
}
