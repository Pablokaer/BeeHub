"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Loader2, X } from "lucide-react";
import { PixelIcon } from "./colmeia/pixel-icon";
import { cn } from "./ui/cn";
import { pluralForm, formatNumber } from "@/lib/format";
import type { Locale } from "@/lib/i18n/locales";
import type { FeedMessages } from "@/lib/i18n/messages/feed";
import { fill } from "@/lib/i18n/text";
import { mediaUrl } from "@/lib/media";
import { createPostAction } from "@/app/actions/social";
import { ActionForm, Input, SubmitButton, Textarea } from "./ui/form";
import { Avatar } from "./ui/avatar";
import { useToast } from "./ui/toast";
import { uploadErrorText, UPLOAD_ACCEPT } from "./ui/image-upload";
import { useUiMessages } from "./i18n/use-ui";

type Identity = { value: string; label: string };

const tool = "inline-flex min-h-10 cursor-pointer items-center gap-1.5 px-2 text-[13px] font-semibold text-muted hover:bg-sunken hover:text-ink aria-pressed:bg-sunken aria-pressed:text-ink focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus";
const field = "h-10 border border-line-strong bg-input px-2 text-[13px] text-ink";
type Suggestion = { handle: string; kind: string; name: string };
/** What ComposerForm shows, from the server's catalog (see ./composer.tsx). */
export type ComposerText = { composer: FeedMessages["composer"]; postTypes: FeedMessages["postTypes"] };

/**
 * Post composer: publish as yourself or as a project/organization you manage,
 * pick a post type, attach up to 4 images or a link, @mention people/projects/orgs.
 * Rendered through `Composer` (./composer.tsx), which hands it the strings of the request's language.
 */
export function ComposerForm({
  viewerUsername,
  viewerAvatar,
  viewerArt,
  identities,
  defaultActingAs = "user",
  placeholder,
  t,
  locale,
}: {
  viewerUsername: string;
  viewerAvatar: string | null;
  viewerArt?: string | null;
  identities: Identity[];
  defaultActingAs?: string;
  placeholder?: string | undefined;
  t: ComposerText;
  locale: Locale;
}) {
  const c = t.composer;
  const ui = useUiMessages();
  const kindLabel = (kind: string) => (kind === "user" ? c.kinds.user : kind === "org" ? c.kinds.org : c.kinds.project);
  const [expanded, setExpanded] = useState(false);
  const [images, setImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [body, setBody] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  // The @word being completed, the highlighted option, and the word the list was dismissed for (Escape or blur).
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  const listId = `${useId()}-mentions`;
  const toast = useToast();
  const open = suggestions.length > 0 && mentionQuery !== null && mentionQuery !== dismissed;

  // After a mention is inserted, put the caret right after it rather than at the end of the text.
  // Declared before the detection effect so it runs first and detection sees the restored caret.
  useEffect(() => {
    const pos = caret.current;
    if (pos === null) return;
    caret.current = null;
    textarea.current?.setSelectionRange(pos, pos);
  }, [body]);

  // @mention autocomplete for the word under the cursor.
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    const upto = body.slice(0, el.selectionStart ?? body.length);
    const query = upto.match(/(?:^|\s)@([a-z0-9-]{1,40})$/i)?.[1];
    setMentionQuery(query ?? null);
    if (!query) {
      setSuggestions([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/mentions?q=${encodeURIComponent(query)}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((d) => {
          setSuggestions(d.results ?? []);
          setActive(0);
        })
        .catch(() => undefined);
    }, 150);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [body]);

  function insertMention(handle: string) {
    const el = textarea.current;
    const pos = el?.selectionStart ?? body.length;
    const before = body.slice(0, pos).replace(/@([a-z0-9-]*)$/i, `@${handle} `);
    caret.current = before.length;
    setBody(before + body.slice(pos));
    setSuggestions([]);
    el?.focus();
  }

  // Combobox keys (A11Y-08): arrows move, Enter or Tab picks, Escape dismisses. Closed, keys behave as usual.
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // keyCode 229: an IME is composing (some browsers report it without isComposing).
    if (!open || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (a + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a - 1 + suggestions.length) % suggestions.length);
    } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && suggestions[active]) {
      e.preventDefault();
      insertMention(suggestions[active].handle);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDismissed(mentionQuery);
    }
  }

  async function upload(files: FileList) {
    const room = 4 - images.length;
    if (room <= 0) return toast(c.tooManyImages, "error");
    setUploading(true);
    try {
      for (const file of Array.from(files).slice(0, room)) {
        const fd = new FormData();
        fd.append("file", file);
        fd.append("purpose", "post");
        const res = await fetch("/api/uploads", { method: "POST", body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(uploadErrorText(data?.error?.message, ui));
        setImages((i) => [...i, data.key]);
      }
    } catch (e) {
      // A network failure throws a TypeError with the browser's own text: show the generic message.
      toast(e instanceof Error && !(e instanceof TypeError) ? e.message : ui.imageUpload.failed, "error");
    } finally {
      setUploading(false);
    }
  }

  return (
    <section aria-label={c.region} className="panel px-3.5 pb-2.5 pt-3.5">
      <ActionForm
        action={createPostAction}
        resetOnSuccess
        onSuccess={() => {
          setImages([]);
          setBody("");
          setShowLink(false);
          setExpanded(false);
        }}
        className="flex flex-col gap-2.5"
      >
        <div className="flex gap-3">
          <Avatar seed={viewerUsername} imageKey={viewerAvatar} art={viewerArt} size="md" />
          <div className="relative flex-1">
            <label htmlFor="composer-body" className="sr-only">
              {c.textLabel}
            </label>
            <Textarea
              ref={textarea}
              id="composer-body"
              name="body"
              rows={expanded ? 4 : 2}
              maxLength={3000}
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                setDismissed(null);
              }}
              onFocus={() => setExpanded(true)}
              onBlur={() => setDismissed(mentionQuery)}
              onKeyDown={onKeyDown}
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={open ? `${listId}-${active}` : undefined}
              placeholder={placeholder ?? c.placeholder}
              className="resize-y"
            />
            {open && (
              <ul id={listId} role="listbox" aria-label={c.mentionList} className="absolute left-0 right-0 top-full z-20 mt-1 border-2 border-line-strong bg-surface py-1 shadow-[3px_3px_0_var(--c-line-strong)]">
                {suggestions.map((s, i) => (
                  <li
                    key={s.handle}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => insertMention(s.handle)}
                    className={cn("flex min-h-10 cursor-pointer items-center gap-2 px-3 py-1.5 text-sm", i === active && "bg-sunken")}
                  >
                    <span className="font-medium">{s.name}</span>
                    <span className="font-mono text-xs text-muted">@{s.handle}</span>
                    <span className="ml-auto text-[11px] text-muted">{kindLabel(s.kind)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p role="status" aria-live="polite" className="sr-only">
              {open ? pluralForm(suggestions.length, c.mentionStatus, locale).replaceAll("#", formatNumber(suggestions.length, locale)) : ""}
            </p>
          </div>
        </div>

        {images.length > 0 && (
          <ul className="flex flex-wrap gap-2 sm:pl-[57px]" aria-label={c.attachedImages}>
            {images.map((k) => (
              <li key={k} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={mediaUrl(k) ?? undefined} alt="" className="size-20 border border-line-strong object-cover" />
                <button type="button" aria-label={c.removeImage} onClick={() => setImages((i) => i.filter((x) => x !== k))} className="absolute -right-2 -top-2 grid size-7 place-items-center border border-line-strong bg-surface hover:bg-sunken">
                  <X className="size-3.5" aria-hidden />
                </button>
                <input type="hidden" name="imageKeys" value={k} />
              </li>
            ))}
          </ul>
        )}
        {showLink && (
          <div className="sm:pl-[57px]">
            <label htmlFor="composer-link" className="sr-only">
              {c.linkLabel}
            </label>
            <Input id="composer-link" name="linkUrl" type="url" placeholder="https://…" />
          </div>
        )}
        {/* Always visible: attach, author and Post. The post type and counter appear while writing. */}
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 border-t border-line pt-2.5 sm:pl-[57px]">
          <label className={tool}>
            {uploading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <PixelIcon name="image" size={18} />}
            {c.image}
            <input type="file" accept={UPLOAD_ACCEPT} multiple className="sr-only" disabled={uploading} onChange={(e) => e.target.files && void upload(e.target.files)} />
          </label>
          <button type="button" onClick={() => setShowLink((s) => !s)} className={tool} aria-pressed={showLink}>
            <PixelIcon name="link" size={18} /> {c.link}
          </button>
          {expanded ? (
            <>
              <label className="sr-only" htmlFor="composer-type">
                {c.postType}
              </label>
              <select id="composer-type" name="type" defaultValue="TEXT" className={field}>
                {Object.entries(t.postTypes)
                  .filter(([v]) => v !== "OPPORTUNITY")
                  .map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
              </select>
            </>
          ) : (
            <input type="hidden" name="type" value="TEXT" />
          )}
          {identities.length > 1 ? (
            <>
              <label className="sr-only" htmlFor="composer-as">
                {c.postAs}
              </label>
              <select id="composer-as" name="actingAs" defaultValue={defaultActingAs} className={cn(field, "max-w-[12rem]")}>
                {identities.map((i) => (
                  <option key={i.value} value={i.value}>
                    {fill(c.asIdentity, { name: i.label })}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <input type="hidden" name="actingAs" value={defaultActingAs} />
          )}
          <span className="ml-auto flex items-center gap-2">
            {expanded && <span className="font-mono text-[11px] text-muted">{body.length}/3000</span>}
            <SubmitButton size="sm" disabled={uploading}>
              {c.submit} <span aria-hidden="true">▸</span>
            </SubmitButton>
          </span>
        </div>
      </ActionForm>
    </section>
  );
}
