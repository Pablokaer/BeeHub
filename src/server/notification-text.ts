import "server-only";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/i18n/locales";
import { feedEn, feedPtBR, type FeedMessages } from "@/lib/i18n/messages/feed";
import { fill } from "@/lib/i18n/text";

/**
 * In-app notification texts in the recipient's language (I18N-02, #230). A notification stores the text
 * it was created with (a snapshot that stays readable if the source changes), so callers pass a
 * `NotificationText` (a catalog key and its values, plain JSON so it also travels in job payloads) and
 * `notify` renders it in the recipient's saved language (`User.locale`), English when they have none.
 */
type Templates = FeedMessages["notify"];
export type NotificationKey = Exclude<keyof Templates, "fallback">;
type FallbackName = keyof Templates["fallback"];

export type NotificationText = {
  key: NotificationKey;
  /** A null or missing value of a name in `notify.fallback` (name, page, partner, team) uses that stand-in. */
  values?: Record<string, string | null | undefined>;
};

const catalogs: Record<Locale, Templates> = { en: feedEn.notify, "pt-BR": feedPtBR.notify };

const isFallback = (name: string, t: Templates): name is FallbackName => Object.hasOwn(t.fallback, name);

/** The locale to write a member's notifications in: their saved preference, else English. */
export function recipientLocale(saved: string | null | undefined): Locale {
  return isLocale(saved) ? saved : DEFAULT_LOCALE;
}

export function renderNotificationText(text: NotificationText | string, locale: Locale): string {
  if (typeof text === "string") return text;
  const t = catalogs[locale];
  const template = t[text.key];
  const values: Record<string, string> = {};
  for (const name of template.match(/\{(\w+)\}/g)?.map((m) => m.slice(1, -1)) ?? []) {
    const value = text.values?.[name];
    values[name] = value ?? (isFallback(name, t) ? t.fallback[name] : "");
  }
  return fill(template, values);
}
