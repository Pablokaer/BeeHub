"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sendMessageAction } from "@/app/actions/social";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { RichText } from "@/components/rich-text";
import { ReportButton } from "@/components/report-dialog";
import { cn } from "@/components/ui/cn";
import { backoffDelay } from "@/lib/backoff";
import { compareMessages, encodeMessageCursor } from "@/lib/message-cursor";
import { fill } from "@/lib/i18n/text";
import type { Locale } from "@/lib/i18n/locales";
import type { Messages } from "@/lib/i18n/messages/en";

type Msg = { id: string; body: string; senderId: string; createdAt: string };

const formatTime = (iso: string, locale: Locale) => new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });

/**
 * Conversation view: renders server messages and receives new ones over server-sent events
 * while the tab is visible. If the stream fails it falls back to a catch-up poll with
 * exponential backoff and jitter (4 s up to 60 s), then tries the stream again. Hidden tabs
 * hold no connection; the server marks the conversation read once per delivered batch.
 */
export function Thread({ conversationId, viewerId, initial, canSend, otherName, otherLastReadAt, closedNotice, t, locale }: { conversationId: string; viewerId: string; initial: Msg[]; canSend: boolean; otherName: string; otherLastReadAt: string | null; closedNotice?: string | undefined; t: Messages["profiles"]["messages"]; locale: Locale }) {
  const [received, setReceived] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const messages = useMemo(() => {
    const map = new Map<string, Msg>();
    for (const m of [...initial, ...received]) map.set(m.id, m);
    return [...map.values()].sort(compareMessages);
  }, [initial, received]);
  const last = messages[messages.length - 1];
  const cursor = useRef("");
  const known = useRef(new Set<string>());
  useEffect(() => {
    // `messages` is sorted, so the cursor (its last entry) only moves forward.
    cursor.current = last ? encodeMessageCursor(last) : "";
    known.current = new Set(messages.map((m) => m.id));
  }, [last, messages]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  useEffect(() => {
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let disposed = false;
    const base = `/api/messages/${conversationId}`;
    const after = () => `after=${encodeURIComponent(cursor.current)}`;
    // Each read also returns a short overlap behind the cursor (late commits): keep new ids only.
    const add = (batch: Msg[]) => {
      const fresh = batch.filter((m) => !known.current.has(m.id));
      for (const m of fresh) known.current.add(m.id);
      if (fresh.length) setReceived((p) => [...p, ...fresh]);
    };
    const stop = () => {
      source?.close();
      source = null;
      clearTimeout(timer);
      timer = undefined;
    };
    const connect = () => {
      stop();
      if (disposed || document.hidden) return;
      if (typeof EventSource === "undefined") return fallBack();
      source = new EventSource(`${base}/stream?${after()}`);
      source.onopen = () => {
        attempt = 0;
      };
      source.addEventListener("messages", (e) => {
        try {
          add((JSON.parse((e as MessageEvent<string>).data) as { messages: Msg[] }).messages);
        } catch {
          /* malformed event: the next one or the next poll catches up */
        }
      });
      // Take over the browser's own reconnect so failures back off instead of hammering.
      source.onerror = () => {
        source?.close();
        source = null;
        fallBack();
      };
    };
    const fallBack = () => {
      clearTimeout(timer);
      timer = setTimeout(poll, backoffDelay(attempt++));
    };
    const poll = async () => {
      timer = undefined;
      if (disposed || document.hidden) return;
      try {
        const res = await fetch(`${base}?${after()}`, { cache: "no-store" });
        if (res.ok && !disposed) add(((await res.json()) as { messages: Msg[] }).messages);
      } catch {
        /* offline: the next attempt backs off further */
      }
      // Try the stream again unless the tab was hidden or reconnected meanwhile.
      if (!disposed && !document.hidden && !source && !timer) connect();
    };
    const onVisibility = () => (document.hidden ? stop() : connect());
    connect();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [conversationId]);

  // Clearing the draft disables Send; keep keyboard focus in the message box for the next one.
  const onSent = useCallback(() => {
    setDraft("");
    document.getElementById("msg-body")?.focus();
  }, []);

  const lastMine = [...messages].reverse().find((m) => m.senderId === viewerId);
  const seen = lastMine && otherLastReadAt && otherLastReadAt >= lastMine.createdAt;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col overflow-y-auto p-4">
        {messages.length === 0 && <p className="m-auto text-sm text-muted">{t.intro}</p>}
        {/* A polite log: screen readers announce new messages only, not the whole thread or the "Seen" receipt. */}
        <div role="log" aria-relevant="additions" aria-label={fill(t.log, { name: otherName })}>
          <ol className="flex flex-col gap-2">
            {messages.map((m) => {
              const mine = m.senderId === viewerId;
              return (
                <li key={m.id} className={cn("flex items-end gap-1", mine ? "justify-end" : "justify-start")}>
                  <div className={cn("max-w-[80%] rounded-2xl px-3.5 py-2 text-sm", mine ? "rounded-br-sm bg-accent text-accent-ink [&_a]:text-accent-ink [&_a]:underline" : "rounded-bl-sm bg-sunken text-ink")}>
                    <RichText text={m.body} />
                    <time dateTime={m.createdAt} className={cn("mt-0.5 block text-right text-[10.5px]", mine ? "text-accent-ink" : "text-muted")}>
                      {formatTime(m.createdAt, locale)}
                    </time>
                  </div>
                  {/* Received messages only: the sender can't report their own. Stays available after a block. */}
                  {!mine && (
                    <ReportButton
                      targetType="MESSAGE"
                      targetId={m.id}
                      label=""
                      ariaLabel={fill(t.reportMessage, { name: otherName, time: formatTime(m.createdAt, locale) })}
                      className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-sunken hover:text-danger"
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </div>
        {seen && <p className="mt-2 text-right text-[11px] text-muted">{t.seen}</p>}
        <div ref={bottom} />
      </div>
      {canSend ? (
        <ActionForm action={sendMessageAction} resetOnSuccess successToast={false} onSuccess={onSent} className="flex items-end gap-2 border-t border-line p-3">
          <input type="hidden" name="conversationId" value={conversationId} />
          <label htmlFor="msg-body" className="sr-only">
            {t.messageLabel}
          </label>
          <textarea
            id="msg-body"
            name="body"
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (draft.trim()) e.currentTarget.form?.requestSubmit();
              }
            }}
            maxLength={4000}
            placeholder={t.placeholder}
            className="max-h-40 min-h-9 flex-1 resize-y rounded-md border border-line-strong bg-surface px-3 py-2 text-sm focus:border-accent"
          />
          <SubmitButton disabled={!draft.trim()}>{t.send}</SubmitButton>
        </ActionForm>
      ) : (
        <p className="border-t border-line p-3 text-center text-[13px] text-muted">{closedNotice ?? t.cantReply}</p>
      )}
    </div>
  );
}
