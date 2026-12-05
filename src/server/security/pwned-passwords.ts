import "server-only";
import { env } from "../env";
import { ValidationError } from "../errors";
import { logger } from "../logger";

const RANGE_URL = "https://api.pwnedpasswords.com/range/";
const LOOKUP_TIMEOUT_MS = 2500;

/**
 * Uppercase hex SHA-1, the lookup key the range API defines. This is not password storage (that is
 * scrypt, see ./crypto.ts): the digest is never stored or logged, and only 5 characters leave.
 */
async function rangeKey(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

/**
 * How many times a password appears in the Have I Been Pwned "Pwned Passwords" corpus, using the
 * k-anonymity range API: only the first 5 hex characters of its SHA-1 leave the server, and the
 * padded response hides which suffix we were looking for. Returns null when the service can't be
 * reached in time, so callers can fail open. Logs never include the password or its hash.
 */
export async function pwnedPasswordCount(
  password: string,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<number | null> {
  const hash = await rangeKey(password);
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  try {
    const res = await (opts.fetch ?? fetch)(RANGE_URL + prefix, {
      headers: { "Add-Padding": "true" },
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) {
      logger.warn("security.pwned_passwords_unavailable", { status: res.status });
      return null;
    }
    for (const line of (await res.text()).split("\n")) {
      const [candidate, count] = line.trim().split(":");
      // Padding entries carry a count of 0.
      if (candidate?.toUpperCase() === suffix.toUpperCase()) return Math.max(0, Number(count) || 0);
    }
    return 0;
  } catch (err) {
    logger.warn("security.pwned_passwords_unavailable", { reason: err instanceof Error ? err.name : "UnknownError" });
    return null;
  }
}

/** Resolves true when the password is known to be breached. */
export type BreachedPasswordCheck = (password: string) => Promise<boolean>;

const defaultCheck: BreachedPasswordCheck = async (password) =>
  env().PWNED_PASSWORDS_CHECK && ((await pwnedPasswordCount(password)) ?? 0) > 0;

let check: BreachedPasswordCheck = defaultCheck;

/** Test seam: replaces the lookup (null restores the Have I Been Pwned one). */
export function setBreachedPasswordCheck(fn: BreachedPasswordCheck | null) {
  check = fn ?? defaultCheck;
}

/** Rejects a new password that appears in known breaches. Fails open when the lookup is unavailable. */
export async function assertPasswordNotBreached(password: string, field = "password") {
  if (await check(password)) {
    throw new ValidationError("Please check the highlighted fields.", {
      [field]: "This password has appeared in a data breach, so it isn't safe to use. Choose a different one.",
    });
  }
}
