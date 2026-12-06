"use client";

import { commentAction } from "@/app/actions/social";
import type { FeedMessages } from "@/lib/i18n/messages/feed";
import { ActionForm, SubmitButton, Textarea } from "./ui/form";

/** Comment or reply composer, shared by the post page and the inline composer under feed posts. */
export function CommentForm({
  postId,
  parentId,
  onDone,
  onCancel,
  autoFocus,
  fieldId,
  t,
}: {
  postId: string;
  parentId?: string;
  onDone?: () => void;
  onCancel?: () => void;
  autoFocus?: boolean;
  fieldId?: string;
  t: FeedMessages["comments"];
}) {
  // Not `c-<id>`: that is the comment anchor (#c-<id>), and a duplicate id would detach the label.
  const id = fieldId ?? `comment-body-${parentId ?? "root"}`;
  return (
    <ActionForm action={commentAction} resetOnSuccess successToast={false} onSuccess={onDone} className="flex flex-col gap-2">
      <input type="hidden" name="postId" value={postId} />
      {parentId && <input type="hidden" name="parentId" value={parentId} />}
      <label htmlFor={id} className="sr-only">
        {parentId ? t.reply : t.comment}
      </label>
      <Textarea id={id} name="body" rows={2} maxLength={1500} required placeholder={parentId ? t.replyPlaceholder : t.commentPlaceholder} autoFocus={autoFocus} />
      <div className="flex justify-end gap-2">
        {onCancel && (
          <button type="button" onClick={onCancel} className="h-8 rounded-md px-2.5 text-[13px] text-muted hover:bg-sunken">
            {t.cancel}
          </button>
        )}
        <SubmitButton size="sm">{parentId ? t.reply : t.comment}</SubmitButton>
      </div>
    </ActionForm>
  );
}
