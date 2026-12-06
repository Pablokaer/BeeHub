import "server-only";
import type { ActionState } from "@/lib/action-state";
import type { Locale } from "@/lib/i18n/locales";
import { profilesEn, profilesPtBR, type ProfilesMessages } from "@/lib/i18n/messages/profiles";
import { fill } from "@/lib/i18n/text";
import { runAction } from "./action-utils";
import { getLocale } from "./i18n";

/**
 * Server-generated text for profiles, network, connections and messages (I18N-03, #231).
 *
 * The services keep throwing English (`profilesEn.server`), so they stay usable outside a request
 * (jobs, tests) and their messages stay stable in logs. The actions of this area run through
 * `localizedAction`, which swaps the toast, error and field messages it returns for the request's
 * language: exact messages by lookup, messages with values in them (`{label} is required`) by pattern.
 * Anything it doesn't recognise is returned as it is.
 */
type Server = ProfilesMessages["server"];
const SERVER: Record<Locale, Server> = { en: profilesEn.server, "pt-BR": profilesPtBR.server };

type Section = "toasts" | "errors" | "generic";
const SECTIONS: Section[] = ["toasts", "errors", "generic"];

/** English text → where it lives, for the exact messages. */
const EXACT = new Map<string, { section: Section; key: string }>();
for (const section of SECTIONS) {
  for (const [key, text] of Object.entries(profilesEn.server[section])) EXACT.set(text, { section, key });
}

type PatternKey = keyof Server["patterns"];
const PLACEHOLDER = /\{(\w+)\}/;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `{label} is required` → /^(?<label>.+?) is required$/ */
const PATTERNS = (Object.entries(profilesEn.server.patterns) as [PatternKey, string][]).map(([key, template]) => {
  const source = template
    .split(PLACEHOLDER)
    .map((part, i) => (i % 2 === 0 ? escape(part) : `(?<${part}>.+?)`))
    .join("");
  return { key, re: new RegExp(`^${source}$`) };
});

/** One server message of this area in a locale; unknown text is returned unchanged. */
export function localizeMessage(text: string, locale: Locale): string {
  if (locale === "en") return text;
  const target = SERVER[locale];
  const exact = EXACT.get(text);
  if (exact) return (target[exact.section] as Record<string, string>)[exact.key] ?? text;
  for (const { key, re } of PATTERNS) {
    const groups = re.exec(text)?.groups;
    if (!groups) continue;
    const values: Record<string, string> = { ...groups };
    if (values.label) values.label = (target.labels as Record<string, string>)[values.label] ?? values.label;
    return fill(target.patterns[key], values);
  }
  return text;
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
