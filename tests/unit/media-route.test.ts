import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Storage, StoredObject } from "@/server/storage";

const canReadMedia = vi.fn<(viewer: unknown, key: string) => Promise<boolean>>();
vi.mock("@/server/auth/viewer", () => ({ getViewer: async () => null }));
vi.mock("@/server/media-access", () => ({ canReadMedia: (viewer: unknown, key: string) => canReadMedia(viewer, key) }));

const storage = {
  put: vi.fn<Storage["put"]>(),
  get: vi.fn<Storage["get"]>(),
  delete: vi.fn<Storage["delete"]>(),
  stat: vi.fn<Storage["stat"]>(),
};
vi.mock("@/server/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/storage")>()),
  getStorage: () => storage,
}));

const { GET, HEAD } = await import("@/app/api/media/[...key]/route");

const KEY = "2026/abcdefghijklmnopqrstuvwx.webp";
const ctx = (key = KEY) => ({ params: Promise.resolve({ key: key.split("/") }) }) as Parameters<typeof GET>[1];
const req = (method: string) => new Request(`http://localhost/api/media/${KEY}`, { method });

function object(bytes: string, onCancel = vi.fn()): StoredObject {
  return {
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(bytes));
        c.close();
      },
      cancel: onCancel,
    }),
    size: bytes.length,
  };
}

describe("/api/media route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canReadMedia.mockResolvedValue(true);
  });

  it("streams an authorized object with the media headers", async () => {
    storage.get.mockResolvedValue(object("webp-bytes"));
    const res = await GET(req("GET"), ctx());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("webp-bytes");
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'");
    expect(canReadMedia).toHaveBeenCalledWith(null, KEY);
  });

  it("never fetches from storage when access is denied", async () => {
    canReadMedia.mockResolvedValue(false);
    for (const [handler, method] of [[GET, "GET"], [HEAD, "HEAD"]] as const) {
      const res = await handler(req(method), ctx());
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.stat).not.toHaveBeenCalled();
  });

  it("returns 404 for an authorized key missing from storage", async () => {
    storage.get.mockResolvedValue(null);
    storage.stat.mockResolvedValue(null);
    expect((await GET(req("GET"), ctx())).status).toBe(404);
    expect((await HEAD(req("HEAD"), ctx())).status).toBe(404);
  });

  it("answers HEAD from metadata, without opening the object", async () => {
    storage.stat.mockResolvedValue({ size: 10 });
    const res = await HEAD(req("HEAD"), ctx());
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.stat).toHaveBeenCalledWith(KEY);
  });

  it("cancels the body if GET is ever invoked for a HEAD request", async () => {
    const onCancel = vi.fn();
    storage.get.mockResolvedValue(object("webp-bytes", onCancel));
    const res = await GET(req("HEAD"), ctx());
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(onCancel).toHaveBeenCalled();
  });

  it("rejects malformed keys before touching storage", async () => {
    expect((await GET(req("GET"), ctx("2026/../../etc/passwd"))).status).toBe(404);
    expect((await HEAD(req("HEAD"), ctx("2026/../../etc/passwd"))).status).toBe(404);
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.stat).not.toHaveBeenCalled();
  });
});
