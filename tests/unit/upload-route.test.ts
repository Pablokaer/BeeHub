import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Viewer } from "@/server/auth/types";

// The real requireVerifiedViewer runs; only the session lookup behind it is stubbed.
const session = vi.hoisted(() => ({ viewer: null as Viewer | null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "session-token" }) }),
  headers: async () => new Headers(),
}));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("@/server/auth/service", () => ({
  resolveSession: async () => (session.viewer ? { session: { id: "session-1" }, viewer: session.viewer } : null),
  createSession: vi.fn(),
  deleteSessionByToken: vi.fn(),
}));

// assertSameOrigin accepts only the APP_URL origin (SEC-15); the requests below come from http://localhost.
const settings = vi.hoisted(() => ({ UPLOAD_MAX_MB: 1, REQUIRE_EMAIL_VERIFICATION: true, APP_URL: "http://localhost", ALLOWED_ORIGINS: [] as string[] }));
vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/env")>();
  return { ...actual, env: () => ({ ...actual.env(), ...settings }) };
});

const storeImage = vi.hoisted(() => vi.fn());
vi.mock("@/server/uploads", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/uploads")>()), storeImage }));

const { POST } = await import("@/app/api/uploads/route");

const MB = 1024 * 1024;
const CHUNK = 64 * 1024;
/** What the Request/NextRequest stream wrapping may pull before the handler reads anything. */
const READ_AHEAD = CHUNK;
const BOUNDARY = "----beehub-test-boundary";
const viewer = (emailVerified: boolean): Viewer => ({
  id: "user-1",
  username: "member",
  role: "USER",
  status: "ACTIVE",
  emailVerified,
  email: "member@example.test",
  displayName: "Member",
  avatarKey: null,
  avatarArt: null,
  headline: null,
  twoFactorEnabled: false,
});

function upload(body: BodyInit, headers: Record<string, string> = {}) {
  return new NextRequest(
    new Request("http://localhost/api/uploads", {
      method: "POST",
      headers: { origin: "http://localhost", "x-forwarded-host": "localhost", ...headers },
      body,
      duplex: "half",
    } as RequestInit),
  );
}

/** A multipart body of `bytes` zero bytes that streams one chunk per read and counts what was read. */
function endlessBody(bytes = Infinity) {
  const read = { bytes: 0 };
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (read.bytes >= bytes) return c.close();
        read.bytes += CHUNK;
        c.enqueue(new Uint8Array(CHUNK));
      },
    },
    // Nothing is buffered on our side; the Request/NextRequest wrapping may still pull one chunk
    // ahead on its own (READ_AHEAD), so the assertions allow that much and no more.
    { highWaterMark: 0 },
  );
  return { stream, read };
}

function imageForm(size = 1024) {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(size)], "photo.jpg", { type: "image/jpeg" }));
  form.append("purpose", "avatar");
  return form;
}

describe("/api/uploads route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settings.UPLOAD_MAX_MB = 1;
    settings.REQUIRE_EMAIL_VERIFICATION = true;
    session.viewer = viewer(true);
    storeImage.mockResolvedValue({ key: "2026/abcdefghijklmnopqrstuvwx.webp", width: 400, height: 400 });
  });

  it("stores an image within the limits", async () => {
    const res = await POST(upload(imageForm()));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ key: "2026/abcdefghijklmnopqrstuvwx.webp", width: 400 });
    expect(storeImage).toHaveBeenCalledTimes(1);
    const [actor, file, purpose] = storeImage.mock.calls[0]!;
    expect(actor).toMatchObject({ id: "user-1" });
    expect(file).toBeInstanceOf(File);
    expect((file as File).size).toBe(1024);
    expect(purpose).toBe("avatar");
  });

  it("rejects a declared Content-Length over the limit without reading the body", async () => {
    const { stream, read } = endlessBody();
    const res = await POST(upload(stream, { "content-type": `multipart/form-data; boundary=${BOUNDARY}`, "content-length": String(2 * MB) }));
    expect(res.status).toBe(413);
    expect((await res.json()).error).toMatchObject({ code: "PAYLOAD_TOO_LARGE", message: "Images must be smaller than 1 MB." });
    expect(read.bytes).toBeLessThanOrEqual(READ_AHEAD);
    expect(storeImage).not.toHaveBeenCalled();
  });

  it("stops reading a body without Content-Length once it passes the limit", async () => {
    const { stream, read } = endlessBody();
    const res = await POST(upload(stream, { "content-type": `multipart/form-data; boundary=${BOUNDARY}` }));
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
    // At most one chunk past the limit (1 MB plus the multipart allowance), plus the wrapper's read-ahead, was ever read.
    expect(read.bytes).toBeGreaterThan(MB);
    expect(read.bytes).toBeLessThanOrEqual(MB + 64 * 1024 + CHUNK + READ_AHEAD);
    expect(storeImage).not.toHaveBeenCalled();
  });

  it("allows the multipart overhead around an image at the size limit", async () => {
    const res = await POST(upload(imageForm(MB)));
    expect(res.status).toBe(201);
    expect((storeImage.mock.calls[0]![1] as File).size).toBe(MB);
  });

  it("rejects a malformed multipart body as a validation error", async () => {
    const { stream } = endlessBody(CHUNK);
    const res = await POST(upload(stream, { "content-type": `multipart/form-data; boundary=${BOUNDARY}` }));
    expect(res.status).toBe(422);
    expect(storeImage).not.toHaveBeenCalled();
  });

  it("requires a verified email before reading the body, unless verification is off", async () => {
    session.viewer = viewer(false);
    const { stream, read } = endlessBody();
    const res = await POST(upload(stream, { "content-type": `multipart/form-data; boundary=${BOUNDARY}` }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("EMAIL_NOT_VERIFIED");
    expect(read.bytes).toBeLessThanOrEqual(READ_AHEAD);
    expect(storeImage).not.toHaveBeenCalled();

    settings.REQUIRE_EMAIL_VERIFICATION = false;
    expect((await POST(upload(imageForm()))).status).toBe(201);
  });

  it("requires a session", async () => {
    session.viewer = null;
    const res = await POST(upload(imageForm()));
    expect(res.status).toBe(401);
    expect(storeImage).not.toHaveBeenCalled();
  });
});
