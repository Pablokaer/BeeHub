"use client";

import { uiMessages, type UiMessages } from "@/lib/i18n/messages/ui";
import { useLocale } from "./client-i18n";

/**
 * The shared UI strings (src/lib/i18n/messages/ui.ts) in the request's locale, for the primitives every
 * area's forms use. Like `useLocale()`, it suspends until the root layout's locale promise resolves, so a
 * component that may render in a prerendered shell sits inside a `<Suspense>` boundary.
 */
export function useUiMessages(): UiMessages {
  return uiMessages[useLocale()];
}
