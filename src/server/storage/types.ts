/** A stored object opened for reading. The body is streamed; read it once. */
export interface StoredObject {
  body: ReadableStream<Uint8Array>;
  /** Size in bytes, when the backend reports it. */
  size?: number | undefined;
  contentType?: string | undefined;
}

/**
 * Where uploaded media bytes live. Keys are relative, slash-separated paths such as
 * `2026/abc.webp`; every implementation rejects unsafe keys (see `assertSafeKey`).
 * Authorization is not the storage's job: callers check access before `get`.
 */
export interface Storage {
  /** Writes (or overwrites) an object. */
  put(key: string, body: Buffer, options: { contentType: string }): Promise<void>;
  /** Opens an object for streaming, or null when it does not exist. */
  get(key: string): Promise<StoredObject | null>;
  /** Removes an object; deleting a missing object is not an error. */
  delete(key: string): Promise<void>;
  /** Size of an object, or null when it does not exist (also serves as `exists`). */
  stat(key: string): Promise<{ size: number } | null>;
}

export class InvalidStorageKeyError extends Error {
  constructor(key: string) {
    super(`Invalid storage key: ${JSON.stringify(key.slice(0, 200))}`);
    this.name = "InvalidStorageKeyError";
  }
}

const SEGMENT_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
/** Windows device names, which open a device instead of a file even with an extension (`nul.webp`). */
const WINDOWS_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Accepts relative keys made of safe segments (letters, digits, `.`, `_`, `-`; no segment
 * starting with a dot), so a key can never be absolute, contain `..`, backslashes, drive
 * letters, NUL or empty segments. Segments ending in a dot or space (which Windows silently strips)
 * and Windows device names (`CON`, `NUL.webp`, `com1`...) are rejected too. Throws `InvalidStorageKeyError` otherwise.
 */
export function assertSafeKey(key: string): void {
  if (typeof key !== "string" || key.length === 0 || key.length > 512) throw new InvalidStorageKeyError(String(key));
  for (const segment of key.split("/")) {
    if (!SEGMENT_RE.test(segment) || segment.endsWith(".") || segment.endsWith(" ") || WINDOWS_DEVICE_RE.test(segment)) {
      throw new InvalidStorageKeyError(key);
    }
  }
}

/** Reads a stored object's whole body (small images only). */
export async function readAll(object: StoredObject): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  const reader = object.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
