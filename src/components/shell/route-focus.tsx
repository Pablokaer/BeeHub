"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { routeFocusTarget } from "@/lib/motion";

/**
 * Mounted once in the root layout. After a client-side navigation, moves focus to the new
 * page's `h1` (or the main landmark) so keyboard and screen-reader users start at the new
 * content instead of the link they left behind (A11Y-11). Next's built-in route announcer
 * already reads the new title aloud, so this only handles focus. The first load is left
 * alone, and in-page anchors (`#comments`) keep the browser's own target.
 */
export function RouteFocus() {
  const pathname = usePathname();
  const previous = useRef(pathname);

  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    if (window.location.hash) return;

    // With Cache Components, Next swaps routes by hiding them in <Activity>, so the new page can
    // still be hidden when this runs, or the heading focused here can be hidden a moment later.
    // Watch a few frames and focus again only while focus is lost (on body or on a hidden node),
    // never when the visitor has already moved it somewhere else.
    let frame = 0;
    let frames = 0;
    let last: HTMLElement | null = null;
    const tick = () => {
      const active = document.activeElement as HTMLElement | null;
      const lost = !active || active === document.body || (active === last && active.checkVisibility?.() === false);
      if (frames === 0 || lost) {
        const target = routeFocusTarget(document);
        if (target) {
          if (!target.hasAttribute("tabindex")) {
            target.setAttribute("tabindex", "-1");
            // Only reachable by script: drop it again so clicks in the page don't focus the heading.
            target.addEventListener("blur", () => target.removeAttribute("tabindex"), { once: true });
          }
          target.dataset.routeFocus = "";
          target.focus({ preventScroll: true });
          last = target;
        }
      }
      if (++frames < 20) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [pathname]);

  return null;
}
