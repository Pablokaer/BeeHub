"use client";

import { useActionState } from "react";
import type { ActionState } from "@/lib/action-state";

/**
 * Marks the notification read on the server, then navigates to its target. The button's
 * accessible name is its content (the notification text and time), prefixed with
 * "Unread:" for screen readers when it hasn't been read.
 */
export function NotificationLink({ action, id, href, unread, children }: { action: (p: ActionState, f: FormData) => Promise<ActionState>; id: string; href: string; unread: boolean; children: React.ReactNode }) {
  const [, formAction, pending] = useActionState(action, null);
  return (
    // aria-disabled (not disabled) keeps focus on the item while pending; onSubmit blocks a repeat.
    <form action={formAction} onSubmit={(e) => pending && e.preventDefault()}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="href" value={href} />
      <button type="submit" aria-disabled={pending || undefined} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-sunken aria-disabled:opacity-70">
        {unread && <span className="sr-only">Unread: </span>}
        {children}
      </button>
    </form>
  );
}
