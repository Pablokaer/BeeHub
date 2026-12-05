"use client";

import { useEffect, useRef } from "react";

/**
 * Keeps keyboard focus when an action swaps its control for a different one after the page
 * refreshes (Connect → Request sent, Apply → Withdraw…). The control that submits marks a
 * key; a control that mounts with the same key takes focus only if the marking control is
 * gone and focus was lost with it, so it never steals focus the user has moved elsewhere.
 * When the action settles and the marking control is still on the page (React reused it),
 * the mark is released.
 */
let marked: { key: string; el: Element; until: number } | null = null;

export function markSwapFocus(key: string | undefined, control: Element | null) {
  if (key && control && document.activeElement === control) marked = { key, el: control, until: Date.now() + 5_000 };
}

export function clearSwapFocus(key: string | undefined) {
  if (key && marked?.key === key) marked = null;
}

/** Drops the mark set by `el` if `el` is still on the page, i.e. it wasn't replaced. */
export function releaseSwapFocus(el: Element | null) {
  if (el && marked?.el === el && el.isConnected) marked = null;
}

export function useSwapFocus<T extends HTMLElement>(key: string | undefined) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!key || marked?.key !== key) return;
    if (Date.now() > marked.until) {
      marked = null;
      return;
    }
    if (marked.el.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    marked = null;
    ref.current?.focus();
  }, [key]);
  return ref;
}
