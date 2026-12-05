import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { S3ServiceException } from "@aws-sdk/client-s3";
import { assertSafeKey, createStorage, InvalidStorageKeyError, LocalStorage, readAll, S3Storage } from "@/server/storage";
import { parseEnv } from "@/server/env";

describe("LocalStorage", () => {
  let parent: string;
  let root: string;
  let storage: LocalStorage;
  beforeAll(async () => {
    parent = await mkdtemp(path.join(os.tmpdir(), "beehub-local-"));
    root = path.join(parent, "uploads");
    storage = new LocalStorage(root);
    // A file next to the root that traversal would reach.
    await writeFile(path.join(parent, "secret.webp"), "secret");
  });
  afterAll(() => rm(parent, { recursive: true, force: true }));

  it("writes under the root in key subdirectories, leaving no temporary files", async () => {
    await storage.put("2026/abc.webp", Buffer.from("img"), { contentType: "image/webp" });
    expect(await readFile(path.join(root, "2026", "abc.webp"), "utf8")).toBe("img");
    expect(await readdir(path.join(root, "2026"))).toEqual(["abc.webp"]);
  });

  it("never reads, writes or deletes outside the root", async () => {
    for (const key of ["../secret.webp", "2026/../../secret.webp", "..", "2026/..", "..\\secret.webp", "C:/secret.webp", "/etc/passwd", "2026/a\0.webp"]) {
      await expect(storage.get(key), key).rejects.toBeInstanceOf(InvalidStorageKeyError);
      await expect(storage.put(key, Buffer.from("x"), { contentType: "image/webp" }), key).rejects.toBeInstanceOf(InvalidStorageKeyError);
      await expect(storage.delete(key), key).rejects.toBeInstanceOf(InvalidStorageKeyError);
    }
    expect(await readFile(path.join(parent, "secret.webp"), "utf8")).toBe("secret");
  });

  it("treats directories as missing objects", async () => {
    await mkdir(path.join(root, "dir"), { recursive: true });
    expect(await storage.get("dir")).toBeNull();
    expect(await storage.stat("dir")).toBeNull();
    expect(await storage.stat("2026/abc.webp/x")).toBeNull();
  });

  it("streams the stored bytes", async () => {
    const object = await storage.get("2026/abc.webp");
    expect(object?.size).toBe(3);
    expect((await readAll(object!)).toString()).toBe("img");
  });
});

describe("assertSafeKey", () => {
  it.each(["2026/abc.webp", "2026/abc_-x.px.webp", "a", "contract-test/9f/b.webp"])("accepts %s", (key) => {
    expect(() => assertSafeKey(key)).not.toThrow();
  });
  it.each(["", "/a", "a/", "a//b", ".", "..", "../a", "a/../b", ".env", "a/.git", "a\\b", "a b", "a:b", "x".repeat(513)])("rejects %j", (key) => {
    expect(() => assertSafeKey(key)).toThrow(InvalidStorageKeyError);
  });
  it.each(["CON", "con", "2026/nul", "NUL.webp", "2026/aux.tar.gz", "Prn", "com1", "COM9.webp", "lpt1", "2026/LPT9.txt", "a.", "2026/b..", "a ", "2026/b.webp "])(
    "rejects the Windows-unsafe segment %j",
    (key) => expect(() => assertSafeKey(key)).toThrow(InvalidStorageKeyError),
  );
  it.each(["console.webp", "nul_x.webp", "com10", "com0", "lpt", "auxiliary", "2026/connect.webp"])("accepts the look-alike %j", (key) => {
    expect(() => assertSafeKey(key)).not.toThrow();
  });
});

describe("storage selection", () => {
  const base = { DATABASE_URL: "postgresql://x", NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv;
  const make = (extra: Record<string, string>) => parseEnv({ ...base, ...extra } as NodeJS.ProcessEnv);

  it("defaults to local storage under UPLOAD_DIR", () => {
    const storage = createStorage(make({ UPLOAD_DIR: "./storage/x" }));
    expect(storage).toBeInstanceOf(LocalStorage);
    expect((storage as LocalStorage).root).toBe(path.resolve("./storage/x"));
  });

  it("uses S3 when STORAGE_DRIVER=s3", () => {
    const storage = createStorage(make({ STORAGE_DRIVER: "s3", S3_BUCKET: "media", S3_REGION: "auto", S3_ENDPOINT: "https://acc.r2.cloudflarestorage.com" }));
    expect(storage).toBeInstanceOf(S3Storage);
    expect((storage as S3Storage).bucket).toBe("media");
  });

  it("refuses an incomplete S3 configuration", () => {
    expect(() => createStorage(make({ STORAGE_DRIVER: "s3", S3_REGION: "auto" }))).toThrow(/bucket/);
    expect(() => createStorage(make({ STORAGE_DRIVER: "s3", S3_BUCKET: "m", S3_REGION: "auto", S3_ACCESS_KEY_ID: "only-id" }))).toThrow(/S3_SECRET_ACCESS_KEY/);
  });

  it("explains a 403 on a lookup (missing s3:ListBucket) instead of reporting it as a generic failure", async () => {
    const s3 = new S3Storage({ bucket: "media", region: "eu-west-1", accessKeyId: "id", secretAccessKey: "secret" });
    const denied = new S3ServiceException({ name: "AccessDenied", $fault: "client", $metadata: { httpStatusCode: 403 }, message: "Access Denied" });
    vi.spyOn(s3.client, "send").mockRejectedValue(denied as never);
    await expect(s3.stat("2026/x.webp")).rejects.toThrow(/s3:ListBucket on arn:aws:s3:::media/);
    await expect(s3.get("2026/x.webp")).rejects.toThrow(/s3:ListBucket/);
    const missing = new S3ServiceException({ name: "NotFound", $fault: "client", $metadata: { httpStatusCode: 404 }, message: "" });
    vi.spyOn(s3.client, "send").mockRejectedValue(missing as never);
    expect(await s3.stat("2026/x.webp")).toBeNull();
    expect(await s3.get("2026/x.webp")).toBeNull();
  });

  it("rejects an unknown driver", () => {
    expect(() => make({ STORAGE_DRIVER: "ftp" })).toThrow(/STORAGE_DRIVER/);
  });
});

describe("production storage configuration", () => {
  const prod = {
    DATABASE_URL: "postgresql://x",
    NODE_ENV: "production",
    TRUSTED_PROXY_HOPS: "0",
    MAIL_TRANSPORT: "log",
    TWO_FACTOR_ENCRYPTION_KEY: "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0",
  } as unknown as NodeJS.ProcessEnv;
  const make = (extra: Record<string, string>) => ({ ...prod, ...extra }) as NodeJS.ProcessEnv;

  it("keeps local storage valid (single instance with a volume)", () => {
    expect(parseEnv(make({})).STORAGE_DRIVER).toBe("local");
  });
  it("requires the bucket and region for s3", () => {
    expect(() => parseEnv(make({ STORAGE_DRIVER: "s3" }))).toThrow(/S3_BUCKET and S3_REGION/);
    expect(() => parseEnv(make({ STORAGE_DRIVER: "s3", S3_BUCKET: "media" }))).toThrow(/S3_REGION/);
    expect(() => parseEnv(make({ STORAGE_DRIVER: "s3", S3_REGION: "eu-west-1" }))).toThrow(/S3_BUCKET/);
    const ok = parseEnv(make({ STORAGE_DRIVER: "s3", S3_BUCKET: "media", S3_REGION: "eu-west-1", S3_FORCE_PATH_STYLE: "true" }));
    expect(ok.S3_FORCE_PATH_STYLE).toBe(true);
  });
  it("requires S3 static credentials to be set together", () => {
    const s3 = { STORAGE_DRIVER: "s3", S3_BUCKET: "media", S3_REGION: "eu-west-1" };
    expect(() => parseEnv(make({ ...s3, S3_ACCESS_KEY_ID: "id" }))).toThrow(/both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY/);
    expect(() => parseEnv(make({ ...s3, S3_SECRET_ACCESS_KEY: "abcdefgh12" }))).toThrow(/both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY/);
    expect(() => parseEnv(make({ ...s3, S3_ACCESS_KEY_ID: "id", S3_SECRET_ACCESS_KEY: "abcdefgh12" }))).not.toThrow();
    expect(() => parseEnv(make(s3))).not.toThrow();
  });
  it("is exempt during next build", () => {
    expect(() => parseEnv(make({ STORAGE_DRIVER: "s3", NEXT_PHASE: "phase-production-build" }))).not.toThrow();
  });
});
