import { Suspense } from "react";
import Link from "next/link";
import { getI18n } from "@/server/i18n";

async function NotFoundContent() {
  const { t } = await getI18n();
  return (
    <>
      <h1 className="mt-1 text-xl font-semibold">{t.notFound.title}</h1>
      <p className="mt-1 text-sm text-muted">{t.notFound.body}</p>
      <div className="mt-5 flex gap-2">
        <Link href="/" className="cm-gold inline-flex h-11 items-center px-4 text-sm">
          {t.notFound.home}
        </Link>
        <Link href="/discover" className="rounded-md border border-line-strong px-3.5 py-2 text-sm">
          {t.common.discover}
        </Link>
      </div>
    </>
  );
}

export default function NotFound() {
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-4 text-center">
      <p className="eyebrow">404</p>
      {/* The copy follows the request's locale, so it streams in behind a boundary. */}
      <Suspense fallback={<div className="h-32" aria-busy="true" />}>
        <NotFoundContent />
      </Suspense>
    </main>
  );
}
