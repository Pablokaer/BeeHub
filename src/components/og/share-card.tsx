import { ImageResponse } from "next/og";
import { siteConfig } from "@/lib/constants";
import type { Locale } from "@/lib/i18n/locales";
import { noticesEn, noticesPtBR } from "@/lib/i18n/messages/notices";

/**
 * Share images for entity pages (LAUNCH-14), drawn by `next/og` in the Colmeia palette.
 *
 * Only public data reaches these cards: crawlers and chat apps fetch them signed out, so the
 * routes load them through src/server/seo.ts, never with the viewer's session. They use the
 * font bundled with `next/og` (nothing is fetched), and as images they don't run scripts, so
 * the page CSP doesn't apply to them.
 *
 * The text is in the language of the request (cookie, else Accept-Language; never the session, see
 * `getAnonymousLocale`), and the response varies on those headers so shared caches keep one copy per
 * language (I18N-07, #243).
 */

export const shareCardSize = { width: 1200, height: 630 };
export const shareCardContentType = "image/png";

const HONEY = "#f8dfa0";
const CREAM = "#fff4d7";
const INK = "#342315";
const ACCENT = "#8a4b0f";
const SIGNAL = "#a8432a";

export type ShareCard = {
  /** Small line above the title, e.g. "Project · AI & ML". */
  eyebrow: string;
  title: string;
  subtitle?: string | null;
  /** Short labels shown as pills (stage, work mode...). */
  badges?: string[];
};

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

const siteMeta: Record<Locale, { tagline: string; description: string }> = { en: noticesEn.meta, "pt-BR": noticesPtBR.meta };

export function shareCardImage(card: ShareCard | null, locale: Locale) {
  const c = card ?? { eyebrow: siteConfig.name, title: siteMeta[locale].tagline, subtitle: siteMeta[locale].description, badges: [] };
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: HONEY, padding: 48 }}>
        <div
          style={{
            flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between",
            background: CREAM, border: `6px solid ${INK}`, boxShadow: `12px 12px 0 ${INK}`, padding: "48px 56px",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontSize: 28, color: SIGNAL, textTransform: "uppercase", letterSpacing: 2 }}>{clip(c.eyebrow, 60)}</div>
            <div style={{ display: "flex", marginTop: 18, fontSize: 68, lineHeight: 1.1, color: INK, fontWeight: 700 }}>{clip(c.title, 80)}</div>
            {c.subtitle && <div style={{ display: "flex", marginTop: 22, fontSize: 32, lineHeight: 1.35, color: INK, opacity: 0.85 }}>{clip(c.subtitle, 150)}</div>}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 14 }}>
              {(c.badges ?? []).slice(0, 3).map((b) => (
                <div key={b} style={{ display: "flex", padding: "8px 18px", fontSize: 24, color: CREAM, background: ACCENT, border: `3px solid ${INK}` }}>
                  {clip(b, 32)}
                </div>
              ))}
            </div>
            <div style={{ display: "flex", fontSize: 36, fontWeight: 700, color: INK }}>{siteConfig.name}</div>
          </div>
        </div>
      </div>
    ),
    { ...shareCardSize, headers: { "Cache-Control": "public, max-age=300", Vary: "Accept-Language, Cookie" } },
  );
}
