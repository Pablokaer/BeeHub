import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Serif, Pixelify_Sans } from "next/font/google";
import { RequestHole } from "@/components/shell/request-hole";
import { THEME_SCRIPT } from "@/components/shell/theme";
import { siteConfig } from "@/lib/constants";
import { ToastProvider } from "@/components/ui/toast";
import { RouteFocus } from "@/components/shell/route-focus";
import { ClientI18nProvider, HtmlLang, type ClientI18n } from "@/components/i18n/client-i18n";
import { getI18n, getLocale } from "@/server/i18n";
import "./globals.css";

const plexSans = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600", "700"], variable: "--font-plex-sans" });
const plexSerif = IBM_Plex_Serif({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-serif", display: "swap" });
const plexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-plex-mono" });
// Pixel display face for short Colmeia headings; self-hosted by next/font, so the CSP stays font-src 'self'.
const pixelify = Pixelify_Sans({ subsets: ["latin"], weight: ["500", "600", "700"], variable: "--font-pixelify", display: "swap" });

/**
 * Site-wide metadata in the request's language (I18N-05): description, OG description and `og:locale`.
 * Reading the locale defers the metadata to request time, which every page already is (RequestHole).
 * No hreflang: URLs carry no locale prefix, so each page has one address for both languages.
 */
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  const description = t.notices.meta.description;
  return {
    metadataBase: new URL(process.env.APP_URL || "http://localhost:3000"),
    openGraph: { type: "website", siteName: siteConfig.name, title: siteConfig.name, description, locale: t.notices.meta.ogLocale },
    twitter: { card: "summary_large_image", title: siteConfig.name, description },
    title: { default: siteConfig.name, template: `%s · ${siteConfig.name}` },
    description,
  };
}

export const viewport: Viewport = {
  themeColor: "#352217",
  colorScheme: "light dark",
};

async function loadClientI18n(): Promise<ClientI18n> {
  return { locale: await getLocale() };
}

/**
 * Hands the request's locale to Client Components as a promise it doesn't await, so everything below
 * still prerenders into the static shell (see src/components/i18n/client-i18n.tsx).
 */
function I18nRoot({ children }: { children: React.ReactNode }) {
  return <ClientI18nProvider value={loadClientI18n()}>{children}</ClientI18nProvider>;
}

async function SkipLink() {
  const { t } = await getI18n();
  return (
    <a href="#main" className="sr-only-focusable fixed left-3 top-3 z-50 bg-surface px-3 py-2 font-semibold text-ink outline outline-2 outline-focus">
      {t.common.skipToContent}
    </a>
  );
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // `lang` is corrected before the first paint by the theme script and kept in step by HtmlLang: reading
    // the locale here would make every page wait for the request (src/lib/i18n/locales.ts LANG_SCRIPT).
    <html lang="en" data-theme="light" className={`${plexSans.variable} ${plexMono.variable} ${plexSerif.variable} ${pixelify.variable}`} suppressHydrationWarning>
      <head>
        {/* Applies the saved day/night choice before the first paint (no theme flash). The CSP
            allows it by hash (src/lib/csp.ts), so keep it a constant string. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <Suspense fallback={null}>
          <SkipLink />
        </Suspense>
        {/* No Suspense around the page itself: React outlines a large boundary's content with an inline
            script, which a prerendered shell can't give the CSP nonce (the e2e CSP test checks /privacy). */}
        <I18nRoot>
          <ToastProvider>{children}</ToastProvider>
          <Suspense fallback={null}>
            <HtmlLang />
          </Suspense>
        </I18nRoot>
        {/* Keeps every page's inline scripts per-request so they carry the CSP nonce. */}
        <Suspense fallback={null}>
          <RequestHole />
        </Suspense>
        <Suspense fallback={null}>
          <RouteFocus />
        </Suspense>
      </body>
    </html>
  );
}
