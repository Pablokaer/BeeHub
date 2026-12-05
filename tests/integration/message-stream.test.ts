import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { UnauthenticatedError } from "@/server/errors";
import { messagesSince, sendMessage, startConversation } from "@/server/messaging";
import { closeMessageHub, listenerCount, MESSAGE_CHANNEL } from "@/server/realtime/message-hub";
import { encodeMessageCursor, isAfterCursor, parseMessageCursor, type MessageCursor } from "@/lib/message-cursor";
import { createUser, resetDb, viewerOf, type TestUser } from "../helpers";

// The route reads the session cookie; tests choose the viewer directly.
const session = vi.hoisted(() => ({ viewer: null as unknown }));
vi.mock("@/server/auth/viewer", () => ({
  requireViewer: async () => {
    if (!session.viewer) throw new UnauthenticatedError();
    return session.viewer;
  },
}));
const { GET } = await import("@/app/api/messages/[id]/stream/route");

afterAll(closeMessageHub);

const cursorOf = (m: { createdAt: Date; id: string }) => parseMessageCursor(encodeMessageCursor(m));
/** Ids past the cursor (what moves it forward); the rest of a read is the overlap window. */
const freshIds = (rows: { createdAt: Date; id: string }[], c: MessageCursor) => rows.filter((m) => isAfterCursor(m, c)).map((m) => m.id);

const open = (conversationId: string, after = "") => {
  const ctrl = new AbortController();
  const req = new NextRequest(`http://localhost/api/messages/${conversationId}/stream?after=${encodeURIComponent(after)}`, { signal: ctrl.signal });
  const res = GET(req, { params: Promise.resolve({ id: conversationId }) } as never);
  return { res, abort: () => ctrl.abort() };
};

/** Reads SSE chunks until `done(text)` holds. */
async function readUntil(res: Response, done: (text: string) => boolean, ms = 10_000) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + ms;
  while (!done(text)) {
    if (Date.now() > deadline) throw new Error(`timed out; got: ${text}`);
    const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 250))]);
    if (chunk?.done) break;
    if (chunk?.value) text += decoder.decode(chunk.value, { stream: true });
  }
  reader.releaseLock();
  return text;
}

describe("message cursor", () => {
  beforeEach(resetDb);

  it("never skips messages written in the same millisecond", async () => {
    const a = await createUser();
    const b = await createUser();
    const conv = await startConversation(a, b.id);
    const at = new Date("2026-12-04T10:00:00.123Z");
    const [m1, m2, m3] = await Promise.all(["one", "two", "three"].map((body) => db.message.create({ data: { conversationId: conv, senderId: a.id, body, createdAt: at } })));
    const ordered = [m1!, m2!, m3!].sort((x, y) => (x.id < y.id ? -1 : 1));

    // The client has only seen the first one: the other two share its timestamp.
    const c1 = cursorOf(ordered[0]!);
    expect(freshIds(await messagesSince(b, conv, c1), c1)).toEqual([ordered[1]!.id, ordered[2]!.id]);
    const c3 = cursorOf(ordered[2]!);
    const again = await messagesSince(b, conv, c3);
    expect(freshIds(again, c3)).toEqual([]);
    // The overlap re-reads what the client already has (it drops known ids), in keyset order.
    expect(again.map((m) => m.id)).toEqual(ordered.map((m) => m.id));
    // A later message in another millisecond still follows.
    const later = await db.message.create({ data: { conversationId: conv, senderId: a.id, body: "four", createdAt: new Date(at.getTime() + 1) } });
    expect(freshIds(await messagesSince(b, conv, c3), c3)).toEqual([later.id]);
    // Old ISO cursors keep working (compared on createdAt only).
    expect((await messagesSince(b, conv, parseMessageCursor(new Date(at.getTime() - 1).toISOString()))).length).toBe(4);
  });

  it("returns a message that committed after the cursor passed its timestamp", async () => {
    const a = await createUser();
    const b = await createUser();
    const conv = await startConversation(a, b.id);
    const now = Date.now();
    const seen = await db.message.create({ data: { conversationId: conv, senderId: a.id, body: "committed first", createdAt: new Date(now) } });
    const cursor = cursorOf(seen);
    expect(freshIds(await messagesSince(b, conv, cursor), cursor)).toEqual([]);
    // Stamped earlier, committed later (a slow transaction): it sorts behind the cursor.
    const late = await db.message.create({ data: { conversationId: conv, senderId: a.id, body: "committed late", createdAt: new Date(now - 500) } });
    const rows = await messagesSince(b, conv, cursor);
    expect(rows.map((m) => m.id)).toContain(late.id);
    // Only rows past the cursor count as new, so the cursor never moves back.
    expect(freshIds(rows, cursor)).toEqual([]);
    // It doesn't count as a new batch: reading it again doesn't mark the conversation read.
    await db.conversationParticipant.updateMany({ where: { conversationId: conv, userId: b.id }, data: { lastReadAt: null } });
    await messagesSince(b, conv, cursor);
    expect((await db.conversationParticipant.findFirstOrThrow({ where: { conversationId: conv, userId: b.id } })).lastReadAt).toBeNull();
    // Far behind the window it is no longer re-read.
    const old = await db.message.create({ data: { conversationId: conv, senderId: a.id, body: "ancient", createdAt: new Date(now - 60_000) } });
    expect((await messagesSince(b, conv, cursor)).map((m) => m.id)).not.toContain(old.id);
  });
});

describe("message stream", () => {
  let a: TestUser, b: TestUser, outsider: TestUser, conv: string;
  const streams: (() => void)[] = [];

  beforeEach(async () => {
    await resetDb();
    a = await createUser();
    b = await createUser();
    outsider = await createUser();
    conv = await startConversation(a, b.id);
  });
  afterEach(() => {
    for (const abort of streams.splice(0)) abort();
    session.viewer = null;
  });

  it("requires a session", async () => {
    session.viewer = null;
    const res = await open(conv).res;
    expect(res.status).toBe(401);
    expect(listenerCount(conv)).toBe(0);
  });

  it("hides conversations from non-participants, like the polling route", async () => {
    session.viewer = viewerOf(outsider);
    const res = await open(conv).res;
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(listenerCount(conv)).toBe(0);
    session.viewer = viewerOf(b);
    expect((await open("does-not-exist").res).status).toBe(404);
  });

  it("pushes committed messages to a participant and cleans up on abort", async () => {
    await sendMessage(a, conv, "before the stream");
    session.viewer = viewerOf(b);
    const s = open(conv);
    streams.push(s.abort);
    const res = await s.res;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await readUntil(res, (t) => t.includes("before the stream"))).toContain("event: messages");
    expect(listenerCount(conv)).toBe(1);

    await sendMessage(a, conv, "pushed live");
    const text = await readUntil(res, (t) => t.includes("pushed live"));
    expect(text).toMatch(/^id: \d+_[a-z0-9]+$/m);
    // Delivered batches mark the conversation read.
    expect((await db.conversationParticipant.findFirstOrThrow({ where: { conversationId: conv, userId: b.id } })).lastReadAt).not.toBeNull();

    // A late commit stamped behind the stream's cursor is still pushed, exactly once.
    await db.message.create({ data: { conversationId: conv, senderId: a.id, body: "late commit", createdAt: new Date(Date.now() - 500) } });
    await sendMessage(a, conv, "after the late one");
    const more = await readUntil(res, (t) => t.includes("after the late one"));
    expect(more).toContain("late commit");
    expect(more).not.toContain("pushed live");

    s.abort();
    await vi.waitFor(() => expect(listenerCount(conv)).toBe(0));
  });

  it("notifies with ids only, never the message text", async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      const payloads: string[] = [];
      client.on("notification", (n) => payloads.push(n.payload ?? ""));
      await client.query(`LISTEN ${MESSAGE_CHANNEL}`);
      await sendMessage(a, conv, "secret body text");
      await vi.waitFor(() => expect(payloads).toEqual([conv]));
    } finally {
      await client.end();
    }
  });
});
