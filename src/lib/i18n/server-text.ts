import type { Locale } from "./locales";
import { noticesEn, noticesPtBR, type NoticesMessages } from "./messages/notices";
import { fill } from "./text";

/**
 * Translates server text written in English (service errors, zod messages, flashes) into the
 * request's language, by matching it whole against `notices.serverText` (I18N-05, #233). Services
 * keep throwing plain English errors, and `runAction` (src/server/action-utils.ts) translates what
 * reaches the member. Text with no entry is returned unchanged, so an untranslated message stays
 * readable English, and text already in Portuguese passes through.
 *
 * `{name}` in an entry matches any text, which is carried over into the translation; a value that is
 * itself one of `fieldLabels` (the `{label}` of the shared zod helpers) is translated too.
 */
type Rule = { pattern: RegExp; names: string[]; key: keyof NoticesMessages["serverText"] };

const PLACEHOLDER = /\{(\w+)\}/g;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compile(): { exact: Map<string, Rule["key"]>; rules: Rule[] } {
  const exact = new Map<string, Rule["key"]>();
  const rules: Rule[] = [];
  for (const [key, text] of Object.entries(noticesEn.serverText) as [Rule["key"], string][]) {
    const names = [...text.matchAll(PLACEHOLDER)].map((m) => m[1] ?? "");
    if (names.length === 0) {
      exact.set(text, key);
      continue;
    }
    const source = text
      .split(PLACEHOLDER)
      .map((part, i) => (i % 2 === 0 ? escape(part) : "(.+?)"))
      .join("");
    rules.push({ pattern: new RegExp(`^${source}$`, "s"), names, key });
  }
  return { exact, rules };
}

let compiled: ReturnType<typeof compile> | undefined;

const catalogs: Record<Exclude<Locale, "en">, NoticesMessages> = { "pt-BR": noticesPtBR };

function label(value: string, target: NoticesMessages): string {
  for (const [key, english] of Object.entries(noticesEn.fieldLabels) as [keyof NoticesMessages["fieldLabels"], string][]) {
    if (english === value) return target.fieldLabels[key];
  }
  return value;
}

export function localizeServerText(locale: Locale, text: string): string {
  if (locale === "en" || !text) return text;
  const target = catalogs[locale];
  compiled ??= compile();
  const key = compiled.exact.get(text);
  if (key) return target.serverText[key];
  for (const rule of compiled.rules) {
    const match = rule.pattern.exec(text);
    if (!match) continue;
    const values: Record<string, string> = {};
    rule.names.forEach((name, i) => (values[name] = label(match[i + 1] ?? "", target)));
    return fill(target.serverText[rule.key], values);
  }
  return text;
}

/** Field errors ({ field: message }) in the request's language. */
export function localizeFieldErrors(locale: Locale, errors: Record<string, string>): Record<string, string> {
  if (locale === "en") return errors;
  return Object.fromEntries(Object.entries(errors).map(([field, message]) => [field, localizeServerText(locale, message)]));
}
