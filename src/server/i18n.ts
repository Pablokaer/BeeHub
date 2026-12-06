import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { formatterFor } from "@/lib/format";
import { LOCALE_COOKIE, resolveLocale, type Locale } from "@/lib/i18n/locales";
import { en, type Messages } from "@/lib/i18n/messages/en";
import { ptBR } from "@/lib/i18n/messages/pt-BR";
import { getViewer, SESSION_COOKIE } from "./auth/viewer";

/**
 * Server side of I18N-01 (#71), following Next's internationalization guide (typed dictionaries
 * loaded on the server) without locale-prefixed URLs. The catalogs never reach the browser: pages pass
 * the strings their client components need as props, and `ClientI18nProvider` hands the error copy to
 * the error boundaries.
 *
 * Reading the locale reads the request (cookies, Accept-Language, the session), so a component that
 * calls `getI18n()` renders at request time and must sit inside a `<Suspense>` boundary (a segment's
 * loading.tsx counts).
 */
const catalogs: Record<Locale, Messages> = { en, "pt-BR": ptBR };

export function messagesFor(locale: Locale): Messages {
  return catalogs[locale];
}

/** The locale of this request: saved preference, then cookie, then Accept-Language, then English. */
export const getLocale = cache(async (): Promise<Locale> => {
  const [jar, h] = await Promise.all([cookies(), headers()]);
  // Only a request with a session cookie can have a saved preference; skip the lookup otherwise.
  const viewer = jar.has(SESSION_COOKIE) ? await getViewer() : null;
  return resolveLocale({ userLocale: viewer?.locale, cookie: jar.get(LOCALE_COOKIE)?.value, acceptLanguage: h.get("accept-language") });
});

/** The locale, its catalog and its formatters, for a Server Component or a `generateMetadata`. */
export const getI18n = cache(async () => {
  const locale = await getLocale();
  return { locale, t: catalogs[locale], fmt: formatterFor(locale) };
});

/**
 * The locale of a request answered the same way for everyone who sends the same cookie and
 * Accept-Language (share images, I18N-07): no session lookup, so a cache keyed by those two headers
 * (`Vary`) stays correct. Crawlers and chat apps send no cookie, so their Accept-Language decides.
 */
export async function getAnonymousLocale(): Promise<Locale> {
  const [jar, h] = await Promise.all([cookies(), headers()]);
  return resolveLocale({ cookie: jar.get(LOCALE_COOKIE)?.value, acceptLanguage: h.get("accept-language") });
}
