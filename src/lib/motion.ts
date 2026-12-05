/** True when the visitor asked the system for less motion (A11Y-11). False on the server. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Scroll behavior for `scrollIntoView`/`scrollTo`: smooth only when motion is welcome. */
export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}

type FocusDocument = Pick<Document, "getElementById" | "activeElement" | "body">;

/**
 * Where focus goes after a client-side route change: the new page's `h1`, or else the main
 * landmark. Returns null when something inside the main landmark already holds focus (a
 * persistent tab link, a field the page focused itself), so a deliberate focus is never stolen.
 */
export function routeFocusTarget(doc: FocusDocument): HTMLElement | null {
  const main = doc.getElementById("main");
  if (!main) return null;
  const active = doc.activeElement;
  if (active && active !== doc.body && active !== main && active.isConnected && main.contains(active)) return null;
  return main.querySelector<HTMLElement>("h1") ?? main;
}
