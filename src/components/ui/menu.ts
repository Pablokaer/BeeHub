"use client";

import { useCallback, useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

const ITEMS = '[role="menuitem"]:not([disabled]):not([aria-disabled="true"])';

/**
 * The WAI-ARIA menu button pattern, shared by every `role="menu"` in the app (A11Y-07):
 * - opening (click, Enter, Space or ArrowDown) focuses the first item, ArrowUp the last;
 * - ArrowUp/ArrowDown move between items (wrapping), Home/End jump to the ends;
 * - Escape, or choosing an item through `close({ focusTrigger: true })`, closes the menu and
 *   returns focus to the trigger; Tab closes it and moves on from the trigger, so a menu
 *   portalled to <body> doesn't send focus to the end of the page;
 * - the menu closes when focus or a click lands outside it and its trigger.
 * Items take `tabIndex={-1}`: focus moves between them with the arrow keys only.
 */
export function useMenu({ onClose }: { onClose?: () => void } = {}) {
  const [open, setOpen] = useState(false);
  const [menuEl, setMenuEl] = useState<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const startAt = useRef<"first" | "last">("first");
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const triggerId = useId();

  const close = useCallback((opts?: { focusTrigger?: boolean }) => {
    setOpen(false);
    onCloseRef.current?.();
    if (opts?.focusTrigger) trigger.current?.focus();
  }, []);

  const items = useCallback(() => Array.from(menuEl?.querySelectorAll<HTMLElement>(ITEMS) ?? []), [menuEl]);

  // Focus goes into the menu as soon as it is on the page (a portalled menu may mount a render later).
  useEffect(() => {
    if (!menuEl) return;
    const list = items();
    (startAt.current === "last" ? list.at(-1) : list[0])?.focus();
    startAt.current = "first";
  }, [menuEl, items]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuEl?.contains(t) && !trigger.current?.contains(t)) close();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") close({ focusTrigger: true });
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, menuEl, close]);

  /** Closes the menu when focus moves to something outside the menu and its trigger. */
  const onBlur = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (open && next && !menuEl?.contains(next) && !trigger.current?.contains(next)) close();
  };

  const onMenuKeyDown = (e: KeyboardEvent) => {
    const list = items();
    if (!list.length) return;
    const i = list.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (e.key === "ArrowDown") next = list[(i + 1) % list.length];
    else if (e.key === "ArrowUp") next = list[(i - 1 + list.length) % list.length];
    else if (e.key === "Home") next = list[0];
    else if (e.key === "End") next = list.at(-1);
    else if (e.key === "Tab") {
      // Not prevented: the browser moves on from the trigger, in page order.
      close({ focusTrigger: true });
      return;
    }
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  const onTriggerKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    startAt.current = e.key === "ArrowUp" ? "last" : "first";
    if (open) {
      const list = items();
      (e.key === "ArrowUp" ? list.at(-1) : list[0])?.focus();
    } else setOpen(true);
  };

  return {
    open,
    close,
    trigger,
    triggerProps: {
      ref: trigger,
      id: triggerId,
      "aria-haspopup": "menu" as const,
      "aria-expanded": open,
      onClick: () => (open ? close() : setOpen(true)),
      onKeyDown: onTriggerKeyDown,
      onBlur,
    },
    menuProps: {
      ref: setMenuEl,
      role: "menu",
      "aria-labelledby": triggerId,
      onKeyDown: onMenuKeyDown,
      onBlur,
    },
  };
}
