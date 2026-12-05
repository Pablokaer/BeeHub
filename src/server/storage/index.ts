import "server-only";
import { env, type Env } from "../env";
import { LocalStorage } from "./local";
import { S3Storage } from "./s3";
import type { Storage } from "./types";

export { LocalStorage } from "./local";
export { S3Storage, type S3StorageOptions } from "./s3";
export { assertSafeKey, InvalidStorageKeyError, readAll, type Storage, type StoredObject } from "./types";

/** The S3 settings of an environment (S3_*), whatever STORAGE_DRIVER says. */
export function s3StorageFromEnv(e: Env): S3Storage {
  return new S3Storage({
    bucket: e.S3_BUCKET,
    region: e.S3_REGION,
    endpoint: e.S3_ENDPOINT || undefined,
    forcePathStyle: e.S3_FORCE_PATH_STYLE,
    accessKeyId: e.S3_ACCESS_KEY_ID || undefined,
    secretAccessKey: e.S3_SECRET_ACCESS_KEY || undefined,
  });
}

/** Builds the storage selected by STORAGE_DRIVER (default `local`, under UPLOAD_DIR). */
export function createStorage(e: Env): Storage {
  return e.STORAGE_DRIVER === "s3" ? s3StorageFromEnv(e) : new LocalStorage(e.UPLOAD_DIR);
}

let cached: Storage | null = null;

/** The process-wide storage for uploaded media. */
export function getStorage(): Storage {
  cached ??= createStorage(env());
  return cached;
}
