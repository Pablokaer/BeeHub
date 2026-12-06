"use client";

import { useEffect, useSyncExternalStore } from "react";
import { reportClientError } from "@/lib/client-errors";
import "./globals.css";
import { errorDigest } from "@/lib/error-digest";
import { errorMessages } from "@/lib/i18n/messages/errors";
import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE, localeForTag, type Locale } from "@/lib/i18n/locales";
import { fill } from "@/lib/i18n/text";

/** The language as the pre-paint script picks it: the `locale` cookie, else the browser's languages. */
function browserLocale(): Locale {
  const saved = document.cookie.match(new RegExp(`(?:^|; )${LOCALE_COOKIE}=([^;]*)`))?.[1];
  if (isLocale(saved)) return saved;
  for (const tag of navigator.languages) {
    const locale = localeForTag(tag);
    if (locale) return locale;
  }
  return DEFAULT_LOCALE;
}

const noSubscription = () => () => {};

/**
 * Replaces the root layout when it fails. Next.js's built-in version inlines a `<style>` element,
 * which the CSP blocks (it has no nonce), so this one uses only our stylesheet and classes. The server
 * failure is reported by `onRequestError` (src/instrumentation.ts); its `digest` is shown as the reference.
 * Every error that reaches it is also reported through POST /api/client-errors (src/lib/client-errors.ts).
 * With the layout gone there is no locale provider: the language comes from the `locale` cookie or the
 * browser, as the pre-paint script picks it (English on the server render).
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    reportClientError(error, { kind: "boundary", boundary: "global" });
  }, [error]);
  const digest = errorDigest(error);
  const locale = useSyncExternalStore(noSubscription, browserLocale, () => DEFAULT_LOCALE);
  const t = errorMessages[locale];
  return (
    <html lang={locale} data-theme="light">
      <body>
        <title>{t.title}</title>
        <main id="main" role="alert" className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-4 text-center">
          <h1 className="text-lg font-semibold">{t.title}</h1>
          <p className="mt-1 text-sm text-muted">{t.body}</p>
          {digest && <p className="mt-2 font-mono text-xs text-muted">{fill(t.reference, { digest })}</p>}
          <button type="button" onClick={() => retry()} className="cm-gold mt-5 inline-flex h-11 items-center px-4 text-sm">
            {t.retry}
          </button>
        </main>
      </body>
    </html>
  );
}
