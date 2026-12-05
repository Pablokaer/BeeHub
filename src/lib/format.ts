import { DEFAULT_LOCALE, type Locale } from "./i18n/locales";

/**
 * Dates, numbers, relative times and plurals in a locale (I18N-01). Pages translated to the request's
 * locale take a formatter from `getI18n()` (src/server/i18n.ts); the bare functions below default to
 * English for the surfaces not translated yet.
 */

type DateInput = Date | string;

const toDate = (date: DateInput) => (typeof date === "string" ? new Date(date) : date);

/** Intl objects are costly to build: keep one per locale and options. */
const cache = new Map<string, unknown>();
function memo<T>(key: string, build: () => T): T {
  let value = cache.get(key) as T | undefined;
  if (value === undefined) {
    value = build();
    cache.set(key, value);
  }
  return value;
}

const relative = (locale: Locale) => memo(`rtf|${locale}`, () => new Intl.RelativeTimeFormat(locale, { numeric: "auto" }));
const dayFormat = (locale: Locale) => memo(`day|${locale}`, () => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }));
const monthFormat = (locale: Locale) => memo(`month|${locale}`, () => new Intl.DateTimeFormat(locale, { month: "short", year: "numeric" }));
const numberFormat = (locale: Locale) => memo(`num|${locale}`, () => new Intl.NumberFormat(locale));
const compactFormat = (locale: Locale) => memo(`compact|${locale}`, () => new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }));
const pluralRules = (locale: Locale) => memo(`plural|${locale}`, () => new Intl.PluralRules(locale));

/** "Just now" for the last 45 seconds (Intl's "now" reads oddly for past events). */
const JUST_NOW: Record<Locale, string> = { en: "just now", "pt-BR": "agora mesmo" };

/** Plural forms of a word or phrase, by Intl.PluralRules category; `other` is required. */
export type PluralForms = { other: string } & Partial<Record<Intl.LDMLPluralRule, string>>;

export function timeAgo(date: DateInput, now = new Date(), locale: Locale = DEFAULT_LOCALE): string {
  const d = toDate(date);
  const diff = (d.getTime() - now.getTime()) / 1000;
  const abs = Math.abs(diff);
  const rtf = relative(locale);
  if (abs < 45) return JUST_NOW[locale];
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  if (abs < 86400 * 7) return rtf.format(Math.round(diff / 86400), "day");
  return dayFormat(locale).format(d);
}

export function formatDate(date: DateInput | null | undefined, locale: Locale = DEFAULT_LOCALE): string {
  if (!date) return "";
  return dayFormat(locale).format(toDate(date));
}

export function formatMonth(date: DateInput | null | undefined, locale: Locale = DEFAULT_LOCALE): string {
  if (!date) return "";
  return monthFormat(locale).format(toDate(date));
}

export function formatNumber(n: number, locale: Locale = DEFAULT_LOCALE): string {
  return numberFormat(locale).format(n);
}

export function compactNumber(n: number, locale: Locale = DEFAULT_LOCALE): string {
  return compactFormat(locale).format(n);
}

/** The form of a phrase for a count, chosen by Intl.PluralRules (without the number). */
export function pluralForm(n: number, forms: PluralForms, locale: Locale = DEFAULT_LOCALE): string {
  return forms[pluralRules(locale).select(n)] ?? forms.other;
}

/** "1 member", "1,200 members": the formatted count and its English word, chosen by Intl.PluralRules. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatNumber(n)} ${pluralForm(n, { one, other: many })}`;
}

/** The formatters of one locale, as `getI18n()` and the client hand them out. */
export function formatterFor(locale: Locale) {
  return {
    locale,
    timeAgo: (date: DateInput, now?: Date) => timeAgo(date, now, locale),
    date: (date: DateInput | null | undefined) => formatDate(date, locale),
    month: (date: DateInput | null | undefined) => formatMonth(date, locale),
    number: (n: number) => formatNumber(n, locale),
    compact: (n: number) => compactNumber(n, locale),
    /** The count and the phrase for it: `count(3, { one: "# code", other: "# codes" })` → "3 codes"; `#` is the formatted number. */
    count: (n: number, forms: PluralForms) => pluralForm(n, forms, locale).replaceAll("#", formatNumber(n, locale)),
  };
}

export type Formatter = ReturnType<typeof formatterFor>;

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0] ?? "";
  if (parts.length === 1) return first.slice(0, 2).toUpperCase();
  return ((first[0] ?? "") + (parts[parts.length - 1]?.[0] ?? "")).toUpperCase();
}

/** Converts a Date to the yyyy-mm-dd value used by <input type="date">. */
export function toDateInput(date: Date | string | null | undefined): string {
  if (!date) return "";
  const d = typeof date === "string" ? new Date(date) : date;
  return d.toISOString().slice(0, 10);
}
