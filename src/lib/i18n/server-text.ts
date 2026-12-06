import type { ActionState } from "@/lib/action-state";
import type { Locale } from "./locales";
import { noticesEn, noticesPtBR, type NoticesMessages } from "./messages/notices";
import { fill } from "./text";

/** A table of English text and its translation, matched by key. */
export type TextTable = { from: Readonly<Record<string, string>>; to: Readonly<Record<string, string>> };

const PLACEHOLDER = /\{(\w+)\}/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const compiled = new Map<string, { re: RegExp; names: string[] }>();
function compile(template: string) {
  let entry = compiled.get(template);
  if (!entry) {
    // split() with a capture group alternates literal text and placeholder names.
    const parts = template.split(new RegExp(PLACEHOLDER, "g"));
    const names = parts.filter((_, i) => i % 2 === 1);
    const source = parts.map((part, i) => (i % 2 === 0 ? escapeRe(part) : "(.+?)")).join("");
    entry = { re: new RegExp(`^${source}$`, "s"), names };
    compiled.set(template, entry);
  }
  return entry;
}

function translateValue(value: string, values: readonly TextTable[]): string {
  for (const { from, to } of values) {
    for (const [key, text] of Object.entries(from)) if (text === value && to[key] !== undefined) return to[key];
  }
  return value;
}

/**
 * Translates English text produced on the server (a service error, a zod message) through a table of
 * known messages: an exact match first, then templates whose `{name}` placeholders capture the varying
 * part, which is itself translated when it appears in one of `values` (field labels, statuses). Text
 * the table doesn't know is returned unchanged.
 */
export function translateServerText(text: string, messages: TextTable, values: readonly TextTable[] = []): string {
  for (const [key, template] of Object.entries(messages.from)) {
    if (template === text && messages.to[key] !== undefined) return messages.to[key];
  }
  for (const [key, template] of Object.entries(messages.from)) {
    const target = messages.to[key];
    if (target === undefined || !PLACEHOLDER.test(template)) continue;
    const { re, names } = compile(template);
    const match = re.exec(text);
    if (!match) continue;
    return fill(target, Object.fromEntries(names.map((name, i) => [name, translateValue(match[i + 1] ?? "", values)])));
  }
  return text;
}

/** A failed action result with its message and field errors translated; other results unchanged. */
export function translateActionState<T>(state: ActionState<T>, messages: TextTable, values: readonly TextTable[] = []): ActionState<T> {
  if (!state || state.ok) return state;
  const tr = (text: string) => translateServerText(text, messages, values);
  return {
    ...state,
    message: tr(state.message),
    ...(state.fieldErrors && { fieldErrors: Object.fromEntries(Object.entries(state.fieldErrors).map(([field, text]) => [field, tr(text)])) }),
  };
}

const noticeCatalogs: Record<Exclude<Locale, "en">, NoticesMessages> = { "pt-BR": noticesPtBR };

/**
 * The shared step every action and flash goes through (I18N-05, #233): `runAction` and `setFlash`
 * (src/server/action-utils.ts) translate English service errors, zod messages and flashes through
 * `notices.serverText`, with `notices.fieldLabels` for the `{label}` of the shared zod helpers. Text
 * with no entry, or already translated, comes back unchanged, so an area's own table (for example
 * `translateActionState` with `projects.server`) still applies afterwards.
 */
export function localizeServerText(locale: Locale, text: string): string {
  if (locale === "en" || !text) return text;
  const target = noticeCatalogs[locale];
  return translateServerText(text, { from: noticesEn.serverText, to: target.serverText }, [{ from: noticesEn.fieldLabels, to: target.fieldLabels }]);
}

/** Field errors ({ field: message }) in the request's language. */
export function localizeFieldErrors(locale: Locale, errors: Record<string, string>): Record<string, string> {
  if (locale === "en") return errors;
  return Object.fromEntries(Object.entries(errors).map(([field, message]) => [field, localizeServerText(locale, message)]));
}
