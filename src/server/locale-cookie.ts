import "server-only";
import { cookies } from "next/headers";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, type Locale } from "@/lib/i18n/locales";
import { env } from "./env";

/** Remembers the interface language in this browser: the language switcher, and the saved preference at sign-in. */
export async function setLocaleCookie(locale: Locale) {
  (await cookies()).set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
    sameSite: "lax",
    secure: env().NODE_ENV === "production",
    // The pre-paint script reads it to set <html lang> (LANG_SCRIPT in src/lib/i18n/locales.ts). Not a secret.
    httpOnly: false,
  });
}
