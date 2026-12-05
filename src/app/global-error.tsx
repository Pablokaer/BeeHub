"use client";

import "./globals.css";

/**
 * Replaces the root layout when it fails. Next.js's built-in version inlines a `<style>` element,
 * which the CSP blocks (it has no nonce), so this one uses only our stylesheet and classes.
 */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en" data-theme="light">
      <body>
        <title>Something went wrong</title>
        <main id="main" role="alert" className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-4 text-center">
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="mt-1 text-sm text-muted">The page couldn&apos;t be loaded. Try again, and if it keeps happening, come back in a few minutes.</p>
          <button type="button" onClick={() => retry()} className="cm-gold mt-5 inline-flex h-11 items-center px-4 text-sm">
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
