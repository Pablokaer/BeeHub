/**
 * The interface languages and how a request picks one (I18N-01, #71). Shared by the server, the
 * client and the pre-paint script, so it has no server-only imports.
 *
 * URLs carry no locale prefix: the locale comes from, in order, the signed-in member's saved
 * preference (`User.locale`), the `locale` cookie, the browser's Accept-Language header, then English.
 */
export const LOCALES = ["en", "pt-BR"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

/** Device preference, set by the language switcher (and from `User.locale` at sign-in). Read by the pre-paint script, so not httpOnly. */
export const LOCALE_COOKIE = "locale";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** Each language named in itself, as the switcher shows it. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", "pt-BR": "Português (Brasil)" };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** The supported locale for one language tag (`pt`, `pt-PT`, `pt-BR` → pt-BR; `en-GB` → en), or null. */
export function localeForTag(tag: string): Locale | null {
  const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
  if (primary === "pt") return "pt-BR";
  if (primary === "en") return "en";
  return null;
}

/**
 * The best supported locale for an Accept-Language header, honouring q-values (`fr, pt-BR;q=0.8`
 * → pt-BR), or null when it names none of them. Malformed entries are skipped.
 */
export function matchAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const ranked = header
    .slice(0, 500)
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return { tag: tag.trim(), weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter((e) => e.tag && e.tag !== "*" && e.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const { tag } of ranked) {
    const locale = localeForTag(tag);
    if (locale) return locale;
  }
  return null;
}

/** Resolution order for a request: saved preference, then cookie, then Accept-Language, then English. */
export function resolveLocale(input: { userLocale?: string | null | undefined; cookie?: string | null | undefined; acceptLanguage?: string | null | undefined }): Locale {
  if (isLocale(input.userLocale)) return input.userLocale;
  if (isLocale(input.cookie)) return input.cookie;
  return matchAcceptLanguage(input.acceptLanguage) ?? DEFAULT_LOCALE;
}

/**
 * Sets `<html lang>` before the first paint. The root layout stays static (a server-read cookie on
 * <html> would make every page request-bound; see Next's "Preventing flash before hydration"
 * guide), so the shell says `lang="en"` and this corrects it from the cookie, else from the
 * browser's languages (what Accept-Language is built from). `HtmlLang` then applies the server's
 * answer, which also covers a saved preference this browser has no cookie for yet.
 * Runs inside the theme script (src/components/shell/theme.ts), which the CSP allows by hash.
 */
export const LANG_SCRIPT = `try{var m=document.cookie.match(/(?:^|; )${LOCALE_COOKIE}=([^;]*)/),l=m?decodeURIComponent(m[1]):"",s=${JSON.stringify(LOCALES)};if(s.indexOf(l)<0){l="${DEFAULT_LOCALE}";for(var n=navigator.languages||[navigator.language],i=0;i<n.length;i++){var p=String(n[i]).toLowerCase().split(/[-_]/)[0];if(p==="pt"){l="pt-BR";break}if(p==="en")break}}document.documentElement.lang=l}catch(e){}`;
