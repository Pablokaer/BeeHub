"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { type ClientErrorBoundary, reportClientError } from "@/lib/client-errors";
import { errorDigest } from "@/lib/error-digest";

/**
 * The body of the segment error boundaries ((app), (site), (auth)/error.tsx), rendered inside the
 * segment's layout. A server render failure is already logged and reported to the error tracker by
 * `onRequestError` (src/instrumentation.ts), with the same `digest` shown here as the support reference.
 * Every error that reaches a boundary (client render errors included) is also reported through
 * POST /api/client-errors (src/lib/client-errors.ts), tagged with the boundary's name.
 * "Try again" calls `retry()`, which re-fetches the segment from the server and re-renders it; `reset()`
 * would only re-render, so a server error would stay broken (see the error.js file convention docs).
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
  return (
    <div role="alert" className={className ?? "mx-auto max-w-md py-16 text-center"}>
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="mt-1 text-sm text-muted">The page couldn&apos;t be loaded. Try again, and if it keeps happening, come back in a few minutes.</p>
      {digest && <p className="mt-2 font-mono text-xs text-muted">Reference: {digest}</p>}
      <Button className="mt-5" onClick={() => retry()}>
        Try again
      </Button>
    </div>
  );
}
