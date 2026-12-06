import "server-only";
import type { ActionState } from "@/lib/action-state";
import type { Locale } from "@/lib/i18n/locales";
import { profilesEn, profilesPtBR, type ProfilesMessages } from "@/lib/i18n/messages/profiles";
import { translateServerText, type TextTable } from "@/lib/i18n/server-text";
import { runAction } from "./action-utils";
import { getLocale } from "./i18n";

/**
 * Server-generated text for profiles, network, connections and messages (I18N-03, #231).
 *
 * The services keep throwing English (`profilesEn.server`), so they stay usable outside a request
 * (jobs, tests) and their messages stay stable in logs. The actions of this area run through
 * `localizedAction`: `runAction` already translates the shared messages (src/lib/i18n/server-text.ts),
 * then this area's table translates its own toasts, errors and messages with the same
 * `translateServerText` (exact text first, then `{n}`-style templates). Unknown text is left as it is.
 */
type Server = ProfilesMessages["server"];

/** One flat English → translation table of the area's server text, keyed `section.key`. */
function table(server: Server): Record<string, string> {
  const out: Record<string, string> = {};
  for (const section of ["toasts", "errors", "generic", "patterns"] as const) {
    for (const [key, text] of Object.entries(server[section])) out[`${section}.${key}`] = text;
  }
  return out;
}

const TABLES: Record<Exclude<Locale, "en">, TextTable> = {
  "pt-BR": { from: table(profilesEn.server), to: table(profilesPtBR.server) },
};

/** One server message of this area in a locale; unknown text is returned unchanged. */
export function localizeMessage(text: string, locale: Locale): string {
  if (locale === "en") return text;
  return translateServerText(text, TABLES[locale]);
}

/** An action result with its message and field errors in a locale. */
export function localizeState<T>(state: ActionState<T>, locale: Locale): ActionState<T> {
  if (!state || locale === "en") return state;
  if (state.ok) return state.message ? { ...state, message: localizeMessage(state.message, locale) } : state;
  const fieldErrors = state.fieldErrors && Object.fromEntries(Object.entries(state.fieldErrors).map(([field, message]) => [field, localizeMessage(message, locale)]));
  return { ...state, message: localizeMessage(state.message, locale), ...(fieldErrors && { fieldErrors }) };
}

/** `runAction`, with the result's text in the language of the request. */
export async function localizedAction<T>(fn: () => Promise<ActionState<T> | void>): Promise<ActionState<T>> {
  const state = await runAction(fn);
  if (!state?.message) return state;
  let locale: Locale;
  try {
    locale = await getLocale();
  } catch {
    // The action already ran: never turn its result into a failure over the language.
    return state;
  }
  return localizeState(state, locale);
}
