import { Suspense } from "react";
import Link from "next/link";
import { Logo } from "@/components/shell/logo";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { siteConfig } from "@/lib/constants";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";

async function AuthLogo() {
  const { t } = await getI18n();
  return <Logo label={fill(t.common.siteHome, { site: siteConfig.name })} />;
}

/** Help link and language switcher; they read the request's locale, so they stream in behind a boundary. */
async function AuthFooter() {
  const { t, locale } = await getI18n();
  return (
    <footer className="mt-8 flex flex-col items-center gap-3 text-center text-xs text-muted">
      <Link href="/contact" className="link">
        {t.auth.needHelp}
      </Link>
      <LanguageSwitcher current={locale} label={t.language.label} />
    </footer>
  );
}

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 py-10">
      <Suspense fallback={<Logo />}>
        <AuthLogo />
      </Suspense>
      <main id="main" tabIndex={-1} className="mt-8 w-full max-w-[400px]">
        {children}
      </main>
      <Suspense fallback={<div className="mt-8 h-16" aria-hidden="true" />}>
        <AuthFooter />
      </Suspense>
    </div>
  );
}
