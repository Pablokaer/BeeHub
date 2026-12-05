/**
 * The `digest` Next.js puts on errors from Server Components: the id of the same failure in the server
 * log and the error tracker (ErrorReport.error.digest), shown to users as the support reference. The
 * error boundaries receive `unknown` (a Client Component can throw anything), so this narrows it.
 */
export function errorDigest(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("digest" in error)) return undefined;
  const { digest } = error as { digest?: unknown };
  return typeof digest === "string" && digest ? digest.slice(0, 100) : undefined;
}
