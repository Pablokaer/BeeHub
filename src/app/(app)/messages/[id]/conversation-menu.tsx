"use client";

import { startTransition, useActionState, useEffect, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { blockInConversationAction } from "@/app/actions/social";
import { ReportDialog } from "@/components/report-dialog";
import { useToast } from "@/components/ui/toast";
import { useMenu } from "@/components/ui/menu";
import { cn } from "@/components/ui/cn";

const menuItem = "block w-full px-3 py-1.5 text-left text-sm hover:bg-sunken focus-visible:bg-sunken";

/**
 * Conversation header menu: report the other member, or block them. Follows the shared menu button
 * pattern (useMenu); the report dialog returns focus to this trigger when it closes (dialog-focus).
 * Blocking takes a second step on the same item, like "Delete post", and the page then re-renders
 * the thread closed.
 */
export function ConversationMenu({ conversationId, otherId, name, canReport, canBlock }: { conversationId: string; otherId: string; name: string; canReport: boolean; canBlock: boolean }) {
  const toast = useToast();
  const [reporting, setReporting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [result, block, blocking] = useActionState(blockInConversationAction, null);
  // Toast once the result is committed, after the refreshed thread: pushed from inside the action's
  // transition, a slow refresh could outlast the toast's own timer and it would never show.
  useEffect(() => {
    if (result && !result.ok) toast(result.message, "error");
    else if (result?.ok && result.message) toast(result.message, "success");
  }, [result, toast]);
  const { open, close, trigger, triggerProps, menuProps } = useMenu({ onClose: () => setConfirming(false) });
  if (!canReport && !canBlock && !reporting) return null;
  return (
    <div className="relative ml-auto">
      <button {...triggerProps} type="button" className="inline-flex size-10 items-center justify-center rounded-md text-muted hover:bg-sunken hover:text-ink" aria-label="Conversation options">
        <MoreHorizontal className="size-5" aria-hidden />
      </button>
      {open && (
        <div {...menuProps} className="absolute right-0 top-full z-20 mt-1 w-56 border-2 border-line-strong bg-surface py-1 shadow-[3px_3px_0_var(--c-line-strong)]">
          {canReport && (
            <button role="menuitem" tabIndex={-1} type="button" className={menuItem} onClick={() => { close({ focusTrigger: true }); setReporting(true); }}>
              Report {name}
            </button>
          )}
          {canBlock &&
            (confirming ? (
              <button
                role="menuitem"
                tabIndex={-1}
                type="button"
                disabled={blocking}
                className="block w-full px-3 py-1.5 text-left text-sm font-medium text-danger hover:bg-danger-soft focus-visible:bg-danger-soft"
                onClick={() => {
                  const f = new FormData();
                  f.append("conversationId", conversationId);
                  startTransition(() => block(f));
                  close({ focusTrigger: true });
                }}
              >
                Confirm block
              </button>
            ) : (
              // React reuses this <button> for "Confirm block", so focus stays on it.
              <button role="menuitem" tabIndex={-1} type="button" className={cn(menuItem, "text-danger")} onClick={() => setConfirming(true)}>
                Block {name}
              </button>
            ))}
        </div>
      )}
      {reporting && <ReportDialog targetType="USER" targetId={otherId} returnFocus={trigger} onClose={() => setReporting(false)} />}
    </div>
  );
}
