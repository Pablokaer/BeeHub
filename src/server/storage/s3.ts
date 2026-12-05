import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { assertSafeKey, type Storage, type StoredObject } from "./types";

export interface S3StorageOptions {
  bucket: string;
  region: string;
  /** Custom endpoint for S3-compatible services (Cloudflare R2, MinIO). Omit for AWS S3. */
  endpoint?: string | undefined;
  /** `bucket.endpoint/key` URLs need DNS per bucket; MinIO usually needs path-style URLs. */
  forcePathStyle?: boolean;
  /** Both or neither; when omitted the SDK's default credential chain is used (IAM role, profile...). */
  accessKeyId?: string | undefined;
  secretAccessKey?: string | undefined;
}

function isNotFound(e: unknown): boolean {
  if (e instanceof S3ServiceException) {
    return e.name === "NoSuchKey" || e.name === "NotFound" || e.$metadata?.httpStatusCode === 404;
  }
  return false;
}

function isAccessDenied(e: unknown): boolean {
  return e instanceof S3ServiceException && (e.name === "AccessDenied" || e.name === "Forbidden" || e.$metadata?.httpStatusCode === 403);
}

/** S3 answers 403 instead of 404 for a missing key when the caller may not list the bucket. */
function accessDeniedError(bucket: string, key: string, cause: unknown): Error {
  return new Error(
    `Access denied reading s3://${bucket}/${key} (HTTP 403). If the object may simply be missing, the credentials probably lack s3:ListBucket on arn:aws:s3:::${bucket} (without it S3 returns 403 instead of 404).`,
    { cause },
  );
}

/**
 * Private objects in an S3-compatible bucket. Objects are never exposed by public URL: the app
 * reads them after its own authorization check and streams them through `/api/media`.
 */
export class S3Storage implements Storage {
  readonly bucket: string;
  readonly client: S3Client;

  constructor(options: S3StorageOptions) {
    if (!options.bucket || !options.region) throw new Error("S3Storage needs a bucket and a region (S3_BUCKET, S3_REGION)");
    if (!!options.accessKeyId !== !!options.secretAccessKey) {
      throw new Error("Set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither to use the default credential chain");
    }
    this.bucket = options.bucket;
    this.client = new S3Client({
      region: options.region,
      ...(options.endpoint && { endpoint: options.endpoint }),
      forcePathStyle: options.forcePathStyle ?? false,
      ...(options.accessKeyId && { credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey ?? "" } }),
      // Newer SDKs add CRC checksums to every request by default, which several S3-compatible services
      // (R2, older MinIO, Ceph...) reject or do not return. Only send them when an operation requires it.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
  }

  async put(key: string, body: Buffer, options: { contentType: string }): Promise<void> {
    assertSafeKey(key);
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: options.contentType, ContentLength: body.length }),
    );
  }

  async get(key: string): Promise<StoredObject | null> {
    assertSafeKey(key);
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!res.Body) return null;
      return {
        body: res.Body.transformToWebStream() as ReadableStream<Uint8Array>,
        size: res.ContentLength,
        contentType: res.ContentType,
      };
    } catch (e) {
      if (isNotFound(e)) return null;
      if (isAccessDenied(e)) throw accessDeniedError(this.bucket, key, e);
      throw e;
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async stat(key: string): Promise<{ size: number } | null> {
    assertSafeKey(key);
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: res.ContentLength ?? 0 };
    } catch (e) {
      if (isNotFound(e)) return null;
      if (isAccessDenied(e)) throw accessDeniedError(this.bucket, key, e);
      throw e;
    }
  }
}
