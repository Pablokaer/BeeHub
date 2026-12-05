import { afterEach, describe, expect, it, vi } from "vitest";
import { routeFocusTarget, scrollBehavior } from "@/lib/motion";

afterEach(() => vi.unstubAllGlobals());

describe("scrollBehavior", () => {
  const withMotion = (reduce: boolean) => vi.stubGlobal("window", { matchMedia: (q: string) => ({ matches: reduce && q === "(prefers-reduced-motion: reduce)" }) });

  it("scrolls smoothly when motion is welcome", () => {
    withMotion(false);
    expect(scrollBehavior()).toBe("smooth");
  });
  it("jumps when the visitor prefers reduced motion", () => {
    withMotion(true);
    expect(scrollBehavior()).toBe("auto");
  });
});

describe("routeFocusTarget", () => {
  // Minimal stand-ins for the DOM nodes the helper reads; the browser behavior is covered in E2E.
  type Fake = { isConnected: boolean; children: Fake[]; tag: string; checkVisibility: () => boolean };
  const node = (tag: string, children: Fake[] = [], visible = true): Fake => ({ tag, isConnected: true, children, checkVisibility: () => visible });
  const within = (root: Fake, n: unknown): boolean => root === n || root.children.some((c) => within(c, n));
  const findAll = (root: Fake, tag: string): Fake[] => root.children.flatMap((c) => [...(c.tag === tag ? [c] : []), ...findAll(c, tag)]);
  const asMain = (m: Fake) => Object.assign(m, { contains: (n: unknown) => within(m, n), querySelectorAll: (s: string) => findAll(m, s) });
  const doc = (main: Fake | null, active: unknown, body: Fake) =>
    ({ getElementById: (id: string) => (id === "main" && main ? asMain(main) : null), activeElement: active, body }) as unknown as Document;

  it("focuses the page h1 after navigating from a link outside main", () => {
    const h1 = node("h1");
    const main = node("main", [node("section", [h1])]);
    expect(routeFocusTarget(doc(main, node("a"), node("body")))).toBe(h1);
  });
  it("skips the h1 of a route Next keeps hidden in an Activity boundary", () => {
    const stale = node("h1");
    const fresh = node("h1");
    const main = node("main", [node("div", [stale], false), node("div", [fresh])]);
    // A hidden ancestor hides the heading too: the fake mirrors checkVisibility() on the h1 itself.
    stale.checkVisibility = () => false;
    expect(routeFocusTarget(doc(main, node("a"), node("body")))).toBe(fresh);
  });
  it("falls back to main when the page has no h1", () => {
    const body = node("body");
    const main = node("main", [node("p")]);
    expect(routeFocusTarget(doc(main, body, body))).toBe(main);
  });
  it("keeps focus on a control inside main that survived the navigation", () => {
    const tab = node("a");
    const main = node("main", [node("h1"), tab]);
    expect(routeFocusTarget(doc(main, tab, node("body")))).toBeNull();
  });
  it("moves focus when the focused link inside main was replaced", () => {
    const h1 = node("h1");
    const gone = { ...node("a"), isConnected: false };
    const main = node("main", [h1, gone]);
    expect(routeFocusTarget(doc(main, gone, node("body")))).toBe(h1);
  });
  it("does nothing on a page without a main landmark", () => {
    expect(routeFocusTarget(doc(null, null, node("body")))).toBeNull();
  });
});
