"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/client-errors";
import "./globals.css";
import { errorDigest } from "@/lib/error-digest";

/**
 * Replaces the root layout when it fails. Next.js's built-in version inlines a `<style>` element,
 * which the CSP blocks (it has no nonce), so this one uses only our stylesheet and classes. The server
 * failure is reported by `onRequestError` (src/instrumentation.ts); its `digest` is shown as the reference.
 * Every error that reaches it is also reported through POST /api/client-errors (src/lib/client-errors.ts).
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    reportClientError(error, { kind: "boundary", boundary: "global" });
  }, [error]);
  const digest = errorDigest(error);
  return (
    <html lang="en" data-theme="light">
      <body>
        <title>Something went wrong</title>
        <main id="main" role="alert" className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-4 text-center">
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="mt-1 text-sm text-muted">The page couldn&apos;t be loaded. Try again, and if it keeps happening, come back in a few minutes.</p>
          {digest && <p className="mt-2 font-mono text-xs text-muted">Reference: {digest}</p>}
          <button type="button" onClick={() => retry()} className="cm-gold mt-5 inline-flex h-11 items-center px-4 text-sm">
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
