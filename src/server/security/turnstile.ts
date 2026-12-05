import "server-only";
import { CHALLENGE_FIELD, CHALLENGE_ORIGIN, challengeConfigured, type ChallengeAction } from "@/lib/challenge";
import { env } from "../env";
import { ValidationError } from "../errors";
import { logger } from "../logger";
import type { RequestContext } from "../auth/types";

const VERIFY_URL = `${CHALLENGE_ORIGIN}/turnstile/v0/siteverify`;
const VERIFY_TIMEOUT_MS = 5000;
// Turnstile tokens are at most 2048 characters.
const MAX_TOKEN_LENGTH = 2048;

type VerifyOptions = {
  ip?: string | null | undefined;
  action: ChallengeAction;
  /** Our site's hostname; a token solved on another hostname is refused. Checked only when both sides have one. */
  hostname?: string | null;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Checks a widget token with Cloudflare's siteverify endpoint. Fails closed: a missing, reused,
 * expired or foreign-action token, a provider error or a timeout all count as not verified.
 */
export async function verifyTurnstileToken(secret: string, token: string, opts: VerifyOptions): Promise<boolean> {
  if (!token || token.length > MAX_TOKEN_LENGTH) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (opts.ip) body.set("remoteip", opts.ip);
  try {
    const res = await (opts.fetch ?? fetch)(VERIFY_URL, {
      method: "POST",
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? VERIFY_TIMEOUT_MS),
    });
    if (!res.ok) {
      logger.warn("security.challenge_unavailable", { status: res.status });
      return false;
    }
    const data = (await res.json()) as { success?: unknown; action?: unknown; hostname?: unknown };
    if (data.success !== true || data.action !== opts.action) return false;
    if (opts.hostname && typeof data.hostname === "string" && data.hostname.toLowerCase() !== opts.hostname.toLowerCase()) return false;
    return true;
  } catch (err) {
    logger.warn("security.challenge_unavailable", { reason: err instanceof Error ? err.name : "UnknownError" });
    return false;
  }
}

export type ChallengeProvider = {
  enabled: boolean;
  verify(token: string, opts: { ip?: string | null | undefined; action: ChallengeAction }): Promise<boolean>;
};

let override: ChallengeProvider | null = null;

/** Test seam: replaces the provider (null restores the one configured by the environment). */
export function setChallengeProvider(provider: ChallengeProvider | null) {
  override = provider;
}

function provider(): ChallengeProvider {
  if (override) return override;
  const e = env();
  if (!challengeConfigured(e)) return { enabled: false, verify: async () => true };
  // Only an explicitly configured APP_URL names our hostname (its default is a development placeholder).
  const hostname = process.env.APP_URL?.trim() ? new URL(e.APP_URL).hostname : null;
  return { enabled: true, verify: (token, opts) => verifyTurnstileToken(e.TURNSTILE_SECRET_KEY.trim(), token, { ...opts, hostname }) };
}

/** The public site key for the widget, or null when the challenge is off. */
export function challengeSiteKey(): string | null {
  const e = env();
  return challengeConfigured(e) ? e.TURNSTILE_SITE_KEY.trim() : null;
}

/**
 * Requires a solved challenge for `action` when the challenge is on. The message is the same
 * whatever the account or address, so it reveals nothing about either.
 */
export async function requireChallenge(action: ChallengeAction, ctx: RequestContext) {
  const p = provider();
  if (!p.enabled) return;
  if (await p.verify(ctx.challengeToken ?? "", { ip: ctx.ip, action })) return;
  throw new ValidationError("Please complete the security check and try again.", {
    [CHALLENGE_FIELD]: "Complete the check to continue.",
  });
}
