import "server-only";
import pg from "pg";
import { db } from "../db";
import { env } from "../env";
import { logger } from "../logger";

/**
 * Push for direct messages, backed by Postgres LISTEN/NOTIFY.
 *
 * Each server process holds ONE dedicated connection that LISTENs on a single channel and
 * fans notifications out in memory to the open streams of that conversation. The payload is
 * only the conversation id: subscribers re-read through the access-checked query.
 *
 * Limitation: NOTIFY reaches every process connected to the same database, so several
 * instances work, but the dedicated connection must bypass transaction-mode poolers
 * (PgBouncer), which drop LISTEN. There is no Redis fan-out.
 */
export const MESSAGE_CHANNEL = "beehub_messages";

type Listener = () => void;
type Hub = {
  /** The listening connection, from the moment it starts connecting. */
  client: pg.Client | null;
  retry: number;
  timer: ReturnType<typeof setTimeout> | null;
  subs: Map<string, Set<Listener>>;
};

// One hub per process (kept across hot reloads in development).
const g = globalThis as unknown as { messageHub?: Hub };
const hub: Hub = (g.messageHub ??= { client: null, retry: 0, timer: null, subs: new Map() });

function dispatch(conversationId: string) {
  for (const fn of hub.subs.get(conversationId) ?? []) fn();
}

function dispatchAll() {
  for (const set of hub.subs.values()) for (const fn of set) fn();
}

function release(client: pg.Client) {
  client.removeAllListeners();
  client.on("error", () => {});
  return client.end().catch(() => {});
}

function connect() {
  if (hub.client || hub.timer) return;
  const client = new pg.Client({ connectionString: env().DATABASE_URL });
  hub.client = client;
  const drop = (err?: unknown) => {
    // Already replaced or closed (closeMessageHub): nothing to recover.
    if (hub.client !== client) return;
    hub.client = null;
    void release(client);
    if (err) logger.warn("messages.listen.error", { err });
    // Reconnect only while someone is listening; the next subscriber reconnects otherwise.
    if (hub.subs.size > 0 && !hub.timer) {
      const delay = Math.min(30_000, 500 * 2 ** hub.retry++);
      hub.timer = setTimeout(() => {
        hub.timer = null;
        connect();
      }, delay);
      hub.timer.unref?.();
    }
  };
  client.on("notification", (n) => {
    if (n.channel === MESSAGE_CHANNEL && n.payload) dispatch(n.payload);
  });
  client.on("error", drop);
  client.on("end", () => drop());
  void (async () => {
    try {
      await client.connect();
      await client.query(`LISTEN ${MESSAGE_CHANNEL}`);
    } catch (err) {
      drop(err);
      return;
    }
    if (hub.client !== client) return;
    hub.retry = 0;
    // Notifications sent before LISTEN was active (first connect or a reconnect) are lost:
    // let every stream re-read from its cursor.
    dispatchAll();
  })();
}

/** Calls `fn` whenever a message is committed to the conversation. Returns the unsubscribe. */
export function subscribeToConversation(conversationId: string, fn: Listener): () => void {
  let set = hub.subs.get(conversationId);
  if (!set) hub.subs.set(conversationId, (set = new Set()));
  set.add(fn);
  connect();
  return () => {
    const s = hub.subs.get(conversationId);
    if (!s) return;
    s.delete(fn);
    if (s.size === 0) hub.subs.delete(conversationId);
  };
}

/**
 * Ends the listening connection (even mid-connect), cancels a pending reconnect and forgets
 * every subscriber (tests and process shutdown). The next subscriber connects again.
 */
export async function closeMessageHub() {
  if (hub.timer) clearTimeout(hub.timer);
  hub.timer = null;
  hub.subs.clear();
  hub.retry = 0;
  const client = hub.client;
  hub.client = null;
  if (client) await release(client);
}

/** Number of open listeners (for tests and diagnostics). */
export function listenerCount(conversationId?: string) {
  if (conversationId) return hub.subs.get(conversationId)?.size ?? 0;
  let n = 0;
  for (const s of hub.subs.values()) n += s.size;
  return n;
}

/** Announces a committed message. Call after the transaction; failures only delay delivery. */
export async function publishNewMessage(conversationId: string) {
  try {
    await db.$executeRaw`SELECT pg_notify(${MESSAGE_CHANNEL}, ${conversationId})`;
  } catch (err) {
    logger.warn("messages.notify.error", { err });
  }
}
