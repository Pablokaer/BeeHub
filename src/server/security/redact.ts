/**
 * Longest input redacted. Some patterns backtrack quadratically on long runs without a match, so the
 * input is cut first; callers then cut the result to their own (shorter) limit.
 */
export const REDACT_MAX_INPUT = 4096;

/**
 * Strips what must not be stored in error columns that staff can read (Job.lastError,
 * EmailOutbox.error): URLs (reset and verification links, SMTP URLs with credentials), email
 * addresses and token parameters. Keeps the rest of the text, so the cause stays diagnosable.
 */
export function redactSecrets(text: string): string {
  return text
    .slice(0, REDACT_MAX_INPUT)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "[url]")
    // No "/" on either side, so scoped package paths in stacks (node_modules/@prisma/client) stay.
    .replace(/[^\s@<>"'(),;:/]+@[^\s@<>"'(),;:/]+/g, "[address]")
    .replace(/\b(token|password|secret)=[^\s&"'<>]+/gi, "$1=[redacted]");
}
