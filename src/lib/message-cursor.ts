/**
 * Keyset cursor for a conversation's messages: (createdAt, id), so two messages written in
 * the same millisecond are never skipped. Clients treat the encoded string as opaque.
 */
export type MessageCursor = { createdAt: Date; id: string | null };

const CURSOR = /^(\d{1,15})_([A-Za-z0-9-]{1,64})$/;

export function encodeMessageCursor(m: { createdAt: Date | string; id: string }): string {
  return `${new Date(m.createdAt).getTime()}_${m.id}`;
}

/**
 * Parses an encoded cursor. A bare ISO timestamp (the pre-keyset format) is still accepted,
 * without the id tiebreak; anything else starts from the beginning of the conversation.
 */
export function parseMessageCursor(raw: string | null | undefined): MessageCursor {
  const start: MessageCursor = { createdAt: new Date(0), id: null };
  if (!raw || raw.length > 100) return start;
  const m = CURSOR.exec(raw);
  if (m?.[2]) return { createdAt: new Date(Number(m[1])), id: m[2] };
  const t = Date.parse(raw);
  return Number.isNaN(t) ? start : { createdAt: new Date(t), id: null };
}

/** True when `m` sorts strictly after the cursor (a cursor without id compares createdAt only). */
export function isAfterCursor(m: { createdAt: Date; id: string }, c: MessageCursor) {
  const t = m.createdAt.getTime() - c.createdAt.getTime();
  return t > 0 || (t === 0 && c.id !== null && m.id > c.id);
}

/** Same order as the server's keyset: createdAt, then id. */
export function compareMessages(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) {
  const t = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (t !== 0) return t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
