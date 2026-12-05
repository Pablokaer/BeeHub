"use client";

import { createContext, use, useEffect, type ReactNode } from "react";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/locales";

/**
 * The request's locale for Client Components that no server parent hands strings to (the error
 * boundaries). The root layout creates the promise without awaiting it, so the static shell doesn't
 * wait for the request; `useLocale()` unwraps it and suspends until it resolves (Next's "share the
 * user across components" pattern for Cache Components).
 */
export type ClientI18n = { locale: Locale };

const ClientI18nContext = createContext<Promise<ClientI18n> | null>(null);

export function ClientI18nProvider({ value, children }: { value: Promise<ClientI18n>; children: ReactNode }) {
  return <ClientI18nContext value={value}>{children}</ClientI18nContext>;
}

/** The request's locale; English outside the provider (the root error boundary). */
export function useLocale(): Locale {
  const promise = use(ClientI18nContext);
  return promise ? use(promise).locale : DEFAULT_LOCALE;
}

/**
 * Applies the server's locale to `<html lang>`: after a switch, and when a saved preference differs from
 * what the pre-paint script guessed from the cookie and the browser's languages.
 */
export function HtmlLang() {
  const locale = useLocale();
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return null;
}
