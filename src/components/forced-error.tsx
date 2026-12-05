import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";

/** Test-only switch: the forced-error pages exist only when the server runs with E2E_ERROR_ROUTES=1 (set by playwright.config.ts). */
export const FORCED_ERROR_FLAG = "E2E_ERROR_ROUTES";
/** Cookie that makes the next render succeed, so a test can tell `retry()` (re-fetches) from `reset()` (does not). */
export const FORCED_ERROR_RECOVER_COOKIE = "e2e_error_recover";

export const forcedErrorMetadata: Metadata = { title: "Forced error", robots: { index: false } };

async function Thrower() {
  const jar = await cookies();
  if (process.env[FORCED_ERROR_FLAG] !== "1") notFound();
  if (jar.get(FORCED_ERROR_RECOVER_COOKIE)?.value === "1") return <p>Recovered after retry</p>;
  throw new Error("Forced render error (E2E_ERROR_ROUTES)");
}

/**
 * A page that fails to render on the server, for the e2e test of the segment error boundaries
 * (tests/e2e/error-boundaries.spec.ts). Without the flag it is a 404. The Suspense boundary keeps the
 * request-time work out of the prerendered shell (cacheComponents); errors still reach the segment's error.tsx.
 */
export function ForcedErrorPage() {
  return (
    <Suspense>
      <Thrower />
    </Suspense>
  );
}
