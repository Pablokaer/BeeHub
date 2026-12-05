"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { type ClientErrorBoundary, reportClientError } from "@/lib/client-errors";
import { errorDigest } from "@/lib/error-digest";
import { errorMessages } from "@/lib/i18n/messages/errors";
import { fill } from "@/lib/i18n/text";
import { useLocale } from "@/components/i18n/client-i18n";

/**
 * The body of the segment error boundaries ((app), (site), (auth)/error.tsx), rendered inside the
 * segment's layout. A server render failure is already logged and reported to the error tracker by
 * `onRequestError` (src/instrumentation.ts), with the same `digest` shown here as the support reference.
 * Every error that reaches a boundary (client render errors included) is also reported through
 * POST /api/client-errors (src/lib/client-errors.ts), tagged with the boundary's name.
 * "Try again" calls `retry()`, which re-fetches the segment from the server and re-renders it; `reset()`
 * would only re-render, so a server error would stay broken (see the error.js file convention docs).
 * The copy follows the request's locale (from the root layout's ClientI18nProvider).
 */
export function ErrorFallback({
  error,
  retry,
  boundary,
  className,
}: {
  error: unknown;
  retry: () => void;
  boundary: ClientErrorBoundary;
  className?: string;
}) {
  useEffect(() => {
    console.error(error);
    reportClientError(error, { kind: "boundary", boundary });
  }, [error, boundary]);
  const digest = errorDigest(error);
  const t = errorMessages[useLocale()];
  return (
    <div role="alert" className={className ?? "mx-auto max-w-md py-16 text-center"}>
      <h1 className="text-lg font-semibold">{t.title}</h1>
      <p className="mt-1 text-sm text-muted">{t.body}</p>
      {digest && <p className="mt-2 font-mono text-xs text-muted">{fill(t.reference, { digest })}</p>}
      <Button className="mt-5" onClick={() => retry()}>
        {t.retry}
      </Button>
    </div>
  );
}
