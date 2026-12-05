"use client";

import { useActionState, useCallback, useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import type { ActionState } from "@/lib/action-state";
import { buttonClass, type ButtonSize, type ButtonVariant } from "./button";
import { clearSwapFocus, markSwapFocus, releaseSwapFocus, useSwapFocus } from "./swap-focus";
import { useToast } from "./toast";

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * A single-button form for one-off actions (follow, accept, archive…).
 * `fields` become hidden inputs. With `confirm`, the first click asks for confirmation inline.
 * Give controls that replace each other after success (Connect → Request sent) the same
 * `swapFocus` key so keyboard focus moves to the new control.
 */
export function ActionButton({
  action,
  fields = {},
  children,
  variant = "secondary",
  size = "sm",
  className,
  confirm,
  successToast = true,
  ariaLabel,
  title,
  swapFocus,
}: {
  action: Action;
  fields?: Record<string, string | number | boolean | null | undefined>;
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  confirm?: string | undefined;
  successToast?: boolean;
  ariaLabel?: string;
  title?: string;
  swapFocus?: string;
}) {
  const [armed, setArmed] = useState(false);
  const toast = useToast();
  // Feedback is raised when the action settles, even if this button is gone after the refresh.
  const run = useCallback(
    async (prev: ActionState, fd: FormData) => {
      const r = await action(prev, fd);
      setArmed(false);
      if (!r?.ok) clearSwapFocus(swapFocus);
      if (r && !r.ok) toast(r.message, "error");
      else if (r?.ok && successToast && r.message) toast(r.message, "success");
      return r;
    },
    [action, toast, successToast, swapFocus],
  );
  const [, formAction, pending] = useActionState(run, null);
  const buttonRef = useSwapFocus<HTMLButtonElement>(swapFocus);
  useEffect(() => {
    if (!pending) releaseSwapFocus(buttonRef.current);
  }, [pending, buttonRef]);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(t);
  }, [armed]);

  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        // The button stays focusable while pending (aria-disabled), so guard repeat submits here.
        if (pending || (confirm && !armed)) {
          e.preventDefault();
          if (!pending) setArmed(true);
          return;
        }
        markSwapFocus(swapFocus, buttonRef.current);
      }}
      className="inline-flex"
    >
      {Object.entries(fields).map(([k, v]) => (v === undefined || v === null ? null : <input key={k} type="hidden" name={k} value={String(v)} />))}
      <button
        ref={buttonRef}
        type="submit"
        aria-disabled={pending || undefined}
        aria-label={armed ? confirm : ariaLabel}
        title={title}
        className={buttonClass(armed ? "danger" : variant, size, className)}
      >
        {pending && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
        {armed ? confirm : children}
      </button>
    </form>
  );
}
