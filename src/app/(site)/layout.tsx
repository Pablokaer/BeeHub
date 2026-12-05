import { Suspense } from "react";
import Link from "next/link";
import { Footer } from "@/components/shell/app-shell";
import { Logo } from "@/components/shell/logo";
import { ButtonLink } from "@/components/ui/button";
import { siteConfig } from "@/lib/constants";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";

/** The header's translated parts read the request's locale, so they stream in behind a boundary. */
async function SiteNav() {
  const { t } = await getI18n();
  return (
    <>
      <Logo label={fill(t.common.siteHome, { site: siteConfig.name })} />
      <nav aria-label={t.nav.main} className="ml-auto flex items-center gap-1 text-sm">
        <Link href="/discover" className="hidden rounded-md px-2.5 py-1.5 text-muted hover:text-ink sm:inline">
          {t.common.discover}
        </Link>
        <Link href="/opportunities" className="hidden rounded-md px-2.5 py-1.5 text-muted hover:text-ink sm:inline">
          {t.common.opportunities}
        </Link>
        <ButtonLink href="/login" variant="ghost" size="sm">
          {t.common.signIn}
        </ButtonLink>
        <ButtonLink href="/signup" size="sm">
          {t.common.join}
        </ButtonLink>
      </nav>
    </>
  );
}

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="site-header sticky top-0 z-30 border-b border-line-strong bg-canvas">
        <div className="site-container flex h-20 items-center gap-4">
          <Suspense fallback={<Logo />}>
            <SiteNav />
          </Suspense>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="flex-1">
        {children}
      </main>
      <Footer />
    </div>
  );
}
