-- I18N-01 (#71): the member's saved interface language ("en" or "pt-BR", validated by the app against
-- LOCALES in src/lib/i18n/locales.ts). Null until they pick one in the language switcher; the locale
-- cookie, then the browser's Accept-Language header, decide meanwhile. Nullable with no default, so
-- adding it rewrites no rows.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "locale" TEXT;
