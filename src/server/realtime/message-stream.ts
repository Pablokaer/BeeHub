import "server-only";
import { encodeMessageCursor, isAfterCursor, type MessageCursor } from "@/lib/message-cursor";
import { logger } from "../logger";
import { MESSAGES_OVERLAP_MS, MESSAGES_PAGE, messagesSince } from "../messaging";
import { subscribeToConversation } from "./message-hub";
import type { Actor } from "../auth/types";

type Msg = Awaited<ReturnType<typeof messagesSince>>[number];

export const HEARTBEAT_MS = 25_000;
// Streams end after a while so the browser reconnects and the session is checked again.
const MAX_LIFETIME_MS = 15 * 60_000;

/**
 * Server-sent events for one open conversation. `initial` is the first page, already read
 * (and access-checked) by the caller. Each notification re-reads through `messagesSince`,
 * which checks participation again; consecutive notifications coalesce into one read.
 */
export function messageEventStream(actor: Actor, conversationId: string, after: MessageCursor, initial: Msg[], signal: AbortSignal) {
  const encoder = new TextEncoder();
  let cursor = after;
  let closed = false;
  let reading = false;
  let again = false;
  let cleanup = () => {};
  // Ids already sent that are still inside the overlap window, so re-reads don't resend them.
  const sent = new Map<string, number>();

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      /** Sends the rows not sent before; returns how many were past the cursor. */
      const emit = (rows: Msg[]) => {
        const fresh = rows.filter((m) => isAfterCursor(m, cursor));
        const last = fresh[fresh.length - 1];
        // The cursor only moves forward; late commits behind it come back through the overlap.
        if (last) cursor = { createdAt: last.createdAt, id: last.id };
        const floor = cursor.createdAt.getTime() - 2 * MESSAGES_OVERLAP_MS;
        for (const [id, t] of sent) if (t < floor) sent.delete(id);
        const messages = rows.filter((m) => !sent.has(m.id));
        for (const m of messages) sent.set(m.id, m.createdAt.getTime());
        if (messages.length) {
          const id = cursor.id ? `id: ${encodeMessageCursor({ createdAt: cursor.createdAt, id: cursor.id })}\n` : "";
          send(`${id}event: messages\ndata: ${JSON.stringify({ messages })}\n\n`);
        }
        return fresh.length;
      };
      const read = async () => {
        if (closed) return;
        if (reading) {
          again = true;
          return;
        }
        reading = true;
        try {
          do {
            again = false;
            let fresh: number;
            do {
              fresh = emit(await messagesSince(actor, conversationId, cursor));
            } while (fresh === MESSAGES_PAGE && !closed);
          } while (again && !closed);
        } catch (err) {
          logger.warn("messages.stream.read_failed", { err });
          cleanup();
        } finally {
          reading = false;
        }
      };

      const unsubscribe = subscribeToConversation(conversationId, () => void read());
      const heartbeat = setInterval(() => send(": ping\n\n"), HEARTBEAT_MS);
      const lifetime = setTimeout(() => cleanup(), MAX_LIFETIME_MS);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        clearTimeout(lifetime);
        unsubscribe();
        signal.removeEventListener("abort", cleanup);
        try {
          controller.close();
        } catch {
          /* already closed or cancelled */
        }
      };
      signal.addEventListener("abort", cleanup, { once: true });
      if (signal.aborted) return cleanup();

      send("retry: 4000\n\n");
      emit(initial);
      // Catch up on anything committed between the first read and the subscription
      // (and on the rest of a full first page).
      void read();
    },
    cancel() {
      cleanup();
    },
  });
}
