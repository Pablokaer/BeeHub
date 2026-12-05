/**
 * Whether the session and sign-in cookies carry the `Secure` attribute.
 *
 * Production marks them Secure whenever the site is served over https, which env validation
 * (appUrlProblem) makes mandatory for every APP_URL except a loopback one. The only production-mode
 * site left without Secure is one served on http://localhost (the e2e run of the standalone build,
 * a local stack): WebKit, unlike Chromium and Firefox, refuses to store a Secure cookie from
 * http://localhost, so the session would never stick there. Development never sets it.
 *
 * Decided from APP_URL, not from the request: a forwarded protocol header could be forged.
 */
export function sessionCookieSecure(nodeEnv: string, appUrl: string): boolean {
  if (nodeEnv !== "production") return false;
  return new URL(appUrl).protocol !== "http:";
}
