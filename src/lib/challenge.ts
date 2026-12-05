/**
 * Bot challenge (Cloudflare Turnstile) constants shared by the proxy (CSP), the server and the
 * widget. The challenge is on only when both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set.
 */
export const CHALLENGE_ORIGIN = "https://challenges.cloudflare.com";

/** Form field carrying the widget's token; also the field error key shown under the widget. */
export const CHALLENGE_FIELD = "challenge";

/** Widget actions, checked against the provider's answer so a token can't be replayed on another form. */
export type ChallengeAction = "signup" | "login" | "password-reset";

export function challengeConfigured(source: { TURNSTILE_SITE_KEY?: string; TURNSTILE_SECRET_KEY?: string; [key: string]: unknown }) {
  return !!source.TURNSTILE_SITE_KEY?.trim() && !!source.TURNSTILE_SECRET_KEY?.trim();
}
