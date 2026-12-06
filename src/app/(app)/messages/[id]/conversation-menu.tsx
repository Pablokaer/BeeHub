"use client";

import { startTransition, useActionState, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { blockInConversationAction } from "@/app/actions/social";
import type { ActionState } from "@/lib/action-state";
import { ReportDialog } from "@/components/report-dialog";
import { useToast } from "@/components/ui/toast";
import { useMenu } from "@/components/ui/menu";
import { cn } from "@/components/ui/cn";
import { fill } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";

const menuItem = "block w-full px-3 py-1.5 text-left text-sm hover:bg-sunken focus-visible:bg-sunken";

/**
 * Conversation header menu: report the other member, or block them. Follows the shared menu button
 * pattern (useMenu); the report dialog returns focus to this trigger when it closes (dialog-focus).
 * Blocking takes a second step on the same item, like "Delete post", and the page then re-renders
 * the thread closed.
 */
export function ConversationMenu({ conversationId, otherId, name, canReport, canBlock, t }: { conversationId: string; otherId: string; name: string; canReport: boolean; canBlock: boolean; t: Messages["profiles"]["messages"] }) {
  const toast = useToast();
  const [reporting, setReporting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [, block, blocking] = useActionState(async (p: ActionState, f: FormData) => {
    const r = await blockInConversationAction(p, f);
    if (r && !r.ok) toast(r.message, "error");
    else if (r?.ok && r.message) toast(r.message, "success");
    return r;
  }, null);
  const { open, close, trigger, triggerProps, menuProps } = useMenu({ onClose: () => setConfirming(false) });
  if (!canReport && !canBlock && !reporting) return null;
  return (
    <div className="relative ml-auto">
      <button {...triggerProps} type="button" className="inline-flex size-10 items-center justify-center rounded-md text-muted hover:bg-sunken hover:text-ink" aria-label={t.options}>
        <MoreHorizontal className="size-5" aria-hidden />
      </button>
      {open && (
        <div {...menuProps} className="absolute right-0 top-full z-20 mt-1 w-56 border-2 border-line-strong bg-surface py-1 shadow-[3px_3px_0_var(--c-line-strong)]">
          {canReport && (
            <button role="menuitem" tabIndex={-1} type="button" className={menuItem} onClick={() => { close({ focusTrigger: true }); setReporting(true); }}>
              {fill(t.report, { name })}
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
                {t.confirmBlock}
              </button>
            ) : (
              // React reuses this <button> for "Confirm block", so focus stays on it.
              <button role="menuitem" tabIndex={-1} type="button" className={cn(menuItem, "text-danger")} onClick={() => setConfirming(true)}>
                {fill(t.block, { name })}
              </button>
            ))}
        </div>
      )}
      {reporting && <ReportDialog targetType="USER" targetId={otherId} returnFocus={trigger} onClose={() => setReporting(false)} />}
    </div>
  );
}
