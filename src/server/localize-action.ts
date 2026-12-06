import "server-only";
import type { ActionState } from "@/lib/action-state";
import { localizeFieldErrors, localizeMessage } from "@/lib/i18n/localize";
import { en, type Messages } from "@/lib/i18n/messages/en";
import { getLocale, messagesFor } from "./i18n";

type Section = { readonly [key: string]: unknown };

/**
 * An action's result in the request's language: its message and field errors, produced in English by
 * the services and schemas, are looked up in `pick(en)` and replaced by the same entry of the request's
 * catalog (see src/lib/i18n/localize.ts). Text the section doesn't hold (user content, another area's
 * message) is left as it is.
 */
export async function localizeState<T>(state: ActionState<T>, pick: (m: Messages) => Section): Promise<ActionState<T>> {
  if (!state || (!state.message && (state.ok || !state.fieldErrors))) return state;
  const locale = await getLocale();
  if (locale === "en") return state;
  const from = pick(en);
  const to = pick(messagesFor(locale));
  if (state.ok) return { ...state, ...(state.message && { message: localizeMessage(state.message, from, to) }) };
  return {
    ...state,
    message: localizeMessage(state.message, from, to),
    ...(state.fieldErrors && { fieldErrors: localizeFieldErrors(state.fieldErrors, from, to) }),
  };
}
