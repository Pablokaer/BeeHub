"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { deleteCommentAction } from "@/app/actions/social";
import { formatterFor } from "@/lib/format";
import type { Locale } from "@/lib/i18n/locales";
import type { FeedMessages } from "@/lib/i18n/messages/feed";
import { CommentForm } from "@/components/comment-form";
import { ActionButton } from "@/components/ui/action-button";
import { Avatar } from "@/components/ui/avatar";
import { RichText, type MentionRef } from "@/components/rich-text";
import { ReportButton } from "@/components/report-dialog";
import { PersonLink } from "@/components/person-link";
import { personName } from "@/lib/people";
import { useToast } from "@/components/ui/toast";

type C = {
  id: string;
  body: string;
  createdAt: string;
  authorId: string;
  author: { username: string; profile: { displayName: string; avatarKey: string | null; avatarArt?: string | null; headline: string | null } | null };
  mentions: MentionRef[];
};

type Text = FeedMessages["comments"];

function CommentItem({ c, viewerId, canModerate, onReply, t, locale }: { c: C; viewerId: string | null; canModerate: boolean; onReply?: (() => void) | undefined; t: Text; locale: Locale }) {
  const name = personName(c.author);
  return (
    <div id={`c-${c.id}`} className="flex gap-2.5">
      <Avatar seed={c.author.username} imageKey={c.author.profile?.avatarKey} art={c.author.profile?.avatarArt} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="rounded-lg bg-sunken px-3 py-2">
          <PersonLink person={c.author} className="link-subtle text-[13px] font-semibold">
            {name}
          </PersonLink>
          {c.author.profile?.headline && <span className="ml-1.5 text-xs text-muted">{c.author.profile.headline}</span>}
          <RichText text={c.body} mentions={c.mentions} className="mt-0.5 text-sm text-ink" />
        </div>
        <div className="mt-1 flex items-center gap-3 pl-1 text-xs text-muted">
          <time dateTime={c.createdAt}>{formatterFor(locale).timeAgo(c.createdAt)}</time>
          {viewerId && onReply && (
            <button type="button" id={`reply-${c.id}`} onClick={onReply} className="font-medium hover:text-ink">
              {t.reply}
            </button>
          )}
          {viewerId && (c.authorId === viewerId || canModerate) && (
            <ActionButton action={deleteCommentAction} fields={{ commentId: c.id }} variant="ghost" size="sm" className="h-6 px-1 text-xs" confirm={t.deleteConfirm}>
              {t.delete}
            </ActionButton>
          )}
          {viewerId && c.authorId !== viewerId && <ReportButton targetType="COMMENT" targetId={c.id} />}
        </div>
      </div>
    </div>
  );
}

export function Comments({ postId, comments, viewerId, canComment, canModerate, t, locale }: { postId: string; comments: (C & { replies: C[] })[]; viewerId: string | null; canComment: boolean; canModerate: boolean; t: Text; locale: Locale }) {
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const toast = useToast();
  // Closing the reply composer (posted or cancelled) removes the focused field; send focus
  // back to the Reply button that opened it.
  const opener = useRef<{ id: string; el: Element | null } | null>(null);
  const openReply = (id: string) => {
    opener.current = { id, el: document.activeElement };
    setReplyTo(id);
  };
  const closeReply = useCallback(() => setReplyTo(null), []);
  const replyPosted = useCallback(() => {
    setReplyTo(null);
    toast(t.replyPosted, "success");
  }, [toast, t.replyPosted]);
  useEffect(() => {
    if (replyTo !== null || !opener.current) return;
    const { id, el } = opener.current;
    opener.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    // Safari/macOS Firefox do not focus a clicked button, so the opener may be <body>.
    const target = el instanceof HTMLElement && el !== document.body && el.isConnected ? el : document.getElementById(`reply-${id}`);
    target?.focus();
  }, [replyTo]);
  return (
    <section id="comments" aria-label={t.region} className="flex flex-col gap-4">
      {canComment && <CommentForm postId={postId} t={t} onDone={() => toast(t.commentPosted, "success")} />}
      {comments.length === 0 && <p className="text-sm text-muted">{t.none}</p>}
      {comments.map((c) => (
        <div key={c.id} className="flex flex-col gap-3">
          <CommentItem c={c} viewerId={viewerId} canModerate={canModerate} onReply={canComment ? () => openReply(c.id) : undefined} t={t} locale={locale} />
          {(c.replies.length > 0 || replyTo === c.id) && (
            <div className="ml-10 flex flex-col gap-3 border-l border-line pl-3">
              {c.replies.map((r) => (
                <CommentItem key={r.id} c={r} viewerId={viewerId} canModerate={canModerate} onReply={canComment ? () => openReply(c.id) : undefined} t={t} locale={locale} />
              ))}
              {replyTo === c.id && <CommentForm postId={postId} parentId={c.id} t={t} onDone={replyPosted} onCancel={closeReply} autoFocus />}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
