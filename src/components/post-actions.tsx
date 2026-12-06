"use client";

import Link from "next/link";
import { startTransition, useActionState, useEffect, useOptimistic, useRef, useState, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";
import { PixelIcon } from "./colmeia/pixel-icon";
import { toggleLikeAction, toggleSaveAction, createPostAction, deletePostAction } from "@/app/actions/social";
import type { ActionState } from "@/lib/action-state";
import { scrollBehavior } from "@/lib/motion";
import { formatterFor } from "@/lib/format";
import type { Locale } from "@/lib/i18n/locales";
import type { FeedMessages } from "@/lib/i18n/messages/feed";
import { ActionForm, SubmitButton, Textarea } from "./ui/form";
import { ReportDialog } from "./report-dialog";
import { CommentForm } from "./comment-form";
import { useToast } from "./ui/toast";
import { useMenu } from "./ui/menu";
import { returnDialogFocus } from "./ui/dialog-focus";
import { cn } from "./ui/cn";

const btn = "inline-flex min-h-10 min-w-11 items-center justify-center gap-1.5 px-2 text-[13px] font-semibold text-muted transition-colors hover:bg-sunken hover:text-ink disabled:opacity-50 aria-disabled:opacity-50";
/** Pixel glyphs read as "off" until the action is active (state is also exposed via aria-pressed). */
const glyphOff = "opacity-60 grayscale";

type ActionsText = FeedMessages["actions"];
/** The strings PostActions and the inline comment box need, from the server's catalog. */
export type PostActionsText = { actions: ActionsText; comments: FeedMessages["comments"] };

export function PostActions({
  postId,
  shareTargetId,
  liked,
  likeCount,
  commentCount,
  shareCount,
  saved,
  signedIn,
  commentsHref,
  standalone,
  quotePreview,
  t,
  locale,
}: {
  postId: string;
  shareTargetId: string;
  liked: boolean;
  likeCount: number;
  commentCount: number;
  shareCount: number;
  saved: boolean;
  signedIn: boolean;
  commentsHref: string;
  /** On the post page the full comment thread is already below, so the button focuses its composer. */
  standalone?: boolean | undefined;
  /** The original post (byline + content), shown under the message in the "share with your thoughts" dialog. */
  quotePreview?: ReactNode;
  t: PostActionsText;
  locale: Locale;
}) {
  const a = t.actions;
  const toast = useToast();
  const [optimistic, setOptimistic] = useOptimistic({ liked, likeCount }, (s, next: boolean) => ({ liked: next, likeCount: s.likeCount + (next ? 1 : -1) }));
  const withToast = (fn: (p: ActionState, f: FormData) => Promise<ActionState>) => async (p: ActionState, f: FormData) => {
    const r = await fn(p, f);
    if (r && !r.ok) toast(r.message, "error");
    else if (r?.ok && r.message) toast(r.message, "success");
    return r;
  };
  const [, likeAction, liking] = useActionState(withToast(toggleLikeAction), null);
  const [, saveAction] = useActionState(withToast(toggleSaveAction), null);
  const [, shareAction, sharing] = useActionState(withToast(createPostAction), null);
  const [quoting, setQuoting] = useState(false);
  // The "Share options" button, where focus returns when the quote dialog closes.
  const quoteFrom = useRef<HTMLElement | null>(null);
  const [commenting, setCommenting] = useState(false);
  const inlineFieldId = `c-inline-${postId}`;
  const openComments = () => {
    if (standalone) {
      const field = document.getElementById("comment-body-root");
      if (field) {
        field.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
        field.focus({ preventScroll: true });
        return;
      }
    }
    setCommenting((open) => !open);
  };

  if (!signedIn) {
    return (
      <div className="flex items-center gap-1 text-[13px] text-muted">
        <span className={btn}>
          <PixelIcon name="heart" size={18} /> {likeCount}
          <span className="sr-only">{a.likes}</span>
        </span>
        <Link href={commentsHref} className={btn}>
          <PixelIcon name="comment" size={18} /> {commentCount}
          <span className="sr-only">{a.comments}</span>
        </Link>
        <span className={btn}>
          <PixelIcon name="share" size={18} /> {shareCount}
        </span>
        <Link href="/login" className="link ml-auto text-[13px]">
          {a.signInToInteract}
        </Link>
      </div>
    );
  }

  const fd = (extra: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(extra)) f.append(k, v);
    return f;
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-0.5">
        <button
          type="button"
          className={cn(btn, optimistic.liked && "bg-sunken text-ink")}
          aria-pressed={optimistic.liked}
          // aria-disabled keeps focus on the button while the like is saved; the guard stops a repeat.
          aria-disabled={liking || undefined}
          onClick={() => {
            if (liking) return;
            startTransition(() => {
              setOptimistic(!optimistic.liked);
              likeAction(fd({ postId }));
            });
          }}
        >
          <PixelIcon name="heart" size={18} className={cn(!optimistic.liked && glyphOff)} />
          <span>{optimistic.likeCount}</span>
          <span className="sr-only">{optimistic.liked ? a.unlike : a.like}</span>
        </button>
        <button type="button" className={cn(btn, commenting && "bg-sunken text-ink")} aria-expanded={standalone ? undefined : commenting} aria-controls={standalone ? undefined : inlineFieldId} onClick={openComments}>
          <PixelIcon name="comment" size={18} className={cn(!commenting && glyphOff)} /> {commentCount}
          <span className="sr-only">{commenting ? a.closeComment : a.comment}</span>
        </button>
        <ShareMenu
          count={shareCount}
          busy={sharing}
          t={a}
          onShare={() => startTransition(() => shareAction(fd({ repostOfId: shareTargetId, actingAs: "user", type: "TEXT", body: "" })))}
          onQuote={(from) => {
            quoteFrom.current = from;
            setQuoting(true);
          }}
        />
        <button type="button" className={cn(btn, "ml-auto", saved && "bg-sunken text-ink")} aria-pressed={saved} onClick={() => startTransition(() => saveAction(fd({ postId })))}>
          <PixelIcon name="bookmark" size={18} className={cn(!saved && glyphOff)} />
          <span className="sr-only sm:not-sr-only">{saved ? a.saved : a.save}</span>
        </button>
      </div>
      {commenting && (
        <div className="mt-2 flex flex-col gap-2 border-t border-line pt-3">
          <CommentForm
            postId={postId}
            fieldId={inlineFieldId}
            autoFocus
            t={t.comments}
            onDone={() => toast(a.commentPosted, "success")}
            onCancel={() => setCommenting(false)}
          />
          {commentCount > 0 && (
            <Link href={commentsHref} className="link self-start text-[13px]">
              {formatterFor(locale).count(commentCount, a.viewComments)}
            </Link>
          )}
        </div>
      )}
      {quoting && <QuoteDialog postId={postId} shareTargetId={shareTargetId} preview={quotePreview} returnFocus={quoteFrom} onClose={() => setQuoting(false)} t={a} />}
    </div>
  );
}

/**
 * "Share with your thoughts": a modal over a blurred page with the message first and the original
 * post right below it. Native <dialog> gives the focus trap and Escape; focus returns to `returnFocus`
 * (the menu item that opened it has unmounted by then, so the element that had focus can't be used).
 */
function QuoteDialog({ postId, shareTargetId, preview, returnFocus, onClose, t }: { postId: string; shareTargetId: string; preview?: ReactNode; returnFocus: RefObject<HTMLElement | null>; onClose: () => void; t: ActionsText }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // showModal() focuses the first control (the close button); start in the message instead.
    d?.querySelector("textarea")?.focus();
  }, []);
  const close = () => ref.current?.close();
  const titleId = `quote-title-${postId}`;
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="cm-dialog cm-dialog-blur cm-quote-dialog"
      onClose={(e) => {
        onClose();
        returnDialogFocus(e.currentTarget, returnFocus.current);
      }}
      onClick={(e) => {
        // A click on the backdrop (outside the dialog box) closes it.
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
        }
      }}
    >
      <div className="cm-dialog-head">
        <h2 id={titleId}>{t.quoteTitle}</h2>
        <button type="button" onClick={close} aria-label={t.close} className="grid size-11 place-items-center hover:bg-sunken">
          <X className="size-5" aria-hidden />
        </button>
      </div>
      <ActionForm action={createPostAction} onSuccess={close} className="flex min-h-0 flex-col gap-3 p-4">
        <input type="hidden" name="repostOfId" value={shareTargetId} />
        <input type="hidden" name="actingAs" value="user" />
        <label htmlFor={`quote-${postId}`} className="sr-only">
          {t.yourMessage}
        </label>
        <Textarea id={`quote-${postId}`} name="body" rows={4} maxLength={3000} placeholder={t.quotePlaceholder} required />
        {preview && (
          <div className="cm-quote-preview" role="group" aria-label={t.originalPost}>
            {preview}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className={btn} onClick={close}>
            {t.cancel}
          </button>
          <SubmitButton size="sm" pendingLabel={t.posting}>
            {t.post}
          </SubmitButton>
        </div>
      </ActionForm>
    </dialog>
  );
}

/**
 * Posts are isolated panels (`isolation: isolate`), so a dropdown inside one can never rise above the
 * next post or the side columns. The menu is portalled to <body> and placed under its trigger, above
 * everything on the page (the sticky header included). useMenu keeps it in the keyboard order.
 */
function useMenuPosition(open: boolean, trigger: RefObject<HTMLButtonElement | null>, width: number) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = trigger.current?.getBoundingClientRect();
      if (!r) return;
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      setPos({ top: r.bottom + window.scrollY + 4, left: left + window.scrollX });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, trigger, width]);
  return pos;
}

const menuItem = "block w-full px-3 py-1.5 text-left text-sm hover:bg-sunken focus-visible:bg-sunken";

function ShareMenu({ count, busy, onShare, onQuote, t }: { count: number; busy: boolean; onShare: () => void; onQuote: (trigger: HTMLElement | null) => void; t: ActionsText }) {
  const { open, close, trigger, triggerProps, menuProps } = useMenu();
  const pos = useMenuPosition(open, trigger, 224);
  return (
    <>
      <button
        {...triggerProps}
        type="button"
        className={btn}
        // aria-disabled (not disabled) while sharing, so focus can return here after "Share now".
        aria-disabled={busy || undefined}
        onClick={() => !busy && triggerProps.onClick()}
        onKeyDown={(e) => !busy && triggerProps.onKeyDown(e)}
      >
        <PixelIcon name="share" size={18} /> {count}
        <span className="sr-only">{t.shareOptions}</span>
      </button>
      {open && pos && createPortal(
        <div {...menuProps} style={{ top: pos.top, left: pos.left }} className="absolute z-[100] w-56 border-2 border-line-strong bg-surface py-1 shadow-[3px_3px_0_var(--c-line-strong)]">
          <button role="menuitem" tabIndex={-1} type="button" className={menuItem} onClick={() => { close({ focusTrigger: true }); onShare(); }}>
            {t.shareNow}
          </button>
          <button role="menuitem" tabIndex={-1} type="button" className={menuItem} onClick={() => { close({ focusTrigger: true }); onQuote(trigger.current); }}>
            {t.shareWithThoughts}
          </button>
        </div>,
        document.body,
      )}
    </>
  );
}

/** Overflow menu: report or delete. */
export function PostMenu({ postId, canDelete, signedIn, redirectAfterDelete, t }: { postId: string; canDelete: boolean; signedIn: boolean; redirectAfterDelete?: boolean | undefined; t: ActionsText }) {
  const [reporting, setReporting] = useState(false);
  const toast = useToast();
  const [, del, deleting] = useActionState(async (p: ActionState, f: FormData) => {
    const r = await deletePostAction(p, f);
    if (r && !r.ok) toast(r.message, "error");
    else if (r?.ok && r.message) toast(r.message, "success");
    return r;
  }, null);
  const [confirming, setConfirming] = useState(false);
  const { open, close, trigger, triggerProps, menuProps } = useMenu({ onClose: () => setConfirming(false) });
  if (!signedIn) return null;
  return (
    <div className="relative">
      <button {...triggerProps} type="button" className="inline-flex size-10 items-center justify-center text-muted hover:bg-sunken hover:text-ink" aria-label={t.postOptions}>
        <PixelIcon name="more" size={16} />
      </button>
      {open && (
        <div {...menuProps} className="absolute right-0 top-full z-20 mt-1 w-48 border-2 border-line-strong bg-surface py-1 shadow-[3px_3px_0_var(--c-line-strong)]">
          {canDelete &&
            (confirming ? (
              <button
                role="menuitem"
                tabIndex={-1}
                type="button"
                disabled={deleting}
                className="block w-full px-3 py-1.5 text-left text-sm font-medium text-danger hover:bg-danger-soft focus-visible:bg-danger-soft"
                onClick={() => {
                  const f = new FormData();
                  f.append("postId", postId);
                  if (redirectAfterDelete) f.append("redirect", "1");
                  startTransition(() => del(f));
                  close({ focusTrigger: true });
                }}
              >
                {t.confirmDelete}
              </button>
            ) : (
              // React reuses this <button> for "Confirm delete", so focus stays on it.
              <button role="menuitem" tabIndex={-1} type="button" className={cn(menuItem, "text-danger")} onClick={() => setConfirming(true)}>
                {t.deletePost}
              </button>
            ))}
          <button role="menuitem" tabIndex={-1} type="button" className={menuItem} onClick={() => { close({ focusTrigger: true }); setReporting(true); }}>
            {t.reportPost}
          </button>
        </div>
      )}
      {reporting && <ReportDialog targetType="POST" targetId={postId} returnFocus={trigger} onClose={() => setReporting(false)} />}
    </div>
  );
}
