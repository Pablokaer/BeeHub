import { Languages } from "lucide-react";
import { setLocaleAction } from "@/app/actions/locale";
import { ActionButton } from "@/components/ui/action-button";
import { cn } from "@/components/ui/cn";
import { LOCALE_NAMES, LOCALES, type Locale } from "@/lib/i18n/locales";

/**
 * One button per other language (each named in its own language, marked with `lang`); the current one
 * is plain text. Works without JavaScript: each button is a small form posting to setLocaleAction.
 */
export function LanguageSwitcher({ current, label, className }: { current: Locale; label: string; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("flex flex-wrap items-center gap-1", className)} data-testid="language-switcher">
      <Languages className="size-4 shrink-0" aria-hidden />
      {LOCALES.map((locale) =>
        locale === current ? (
          <span key={locale} lang={locale} aria-current="true" className="px-2 font-semibold text-ink">
            {LOCALE_NAMES[locale]}
          </span>
        ) : (
          <ActionButton key={locale} action={setLocaleAction} fields={{ locale }} variant="ghost" size="sm" successToast={false} className="h-8 px-2 font-normal">
            <span lang={locale}>{LOCALE_NAMES[locale]}</span>
          </ActionButton>
        ),
      )}
    </div>
  );
}
