"use client";

import { ErrorFallback } from "@/components/error-fallback";

/** Keeps the segment's layout when one of its pages fails to render. */
export default function ErrorBoundary({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorFallback error={error} retry={retry} boundary="site" />;
}
