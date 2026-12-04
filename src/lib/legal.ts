/**
 * Current versions of the Terms of Service and the Privacy Policy. Each member's accepted versions
 * are stored on their User row (termsVersion / privacyVersion, with the time). Bump a version when
 * the text changes in a way members must agree to again: everyone signed in is then asked to accept
 * it (the notice under the top bar, src/components/shell/app-shell.tsx).
 */
export const TERMS_VERSION = "2026-12-04";
export const PRIVACY_VERSION = "2026-12-04";

/** True when the member has accepted both current versions. */
export function hasAcceptedCurrentTerms(u: { termsVersion: string | null; privacyVersion: string | null }) {
  return u.termsVersion === TERMS_VERSION && u.privacyVersion === PRIVACY_VERSION;
}
