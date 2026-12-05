/**
 * Single source of truth for the Terms of Service and Privacy Policy metadata.
 *
 * - Bump TERMS_VERSION / PRIVACY_VERSION (and the effective date) whenever the text changes
 *   materially; acceptance records (PRIV-03) store these version strings. Each member's accepted
 *   versions are on their User row (termsVersion / privacyVersion, with the time); after a bump,
 *   everyone signed in is asked to accept again (the notice under the top bar,
 *   src/components/shell/app-shell.tsx).
 * - Every value in square brackets is a placeholder only the owner can supply. They are all
 *   listed in docs/legal/README.md. A unit test refuses LEGAL_REVIEWED = true while any
 *   placeholder below is still unfilled.
 * - Flip LEGAL_REVIEWED to true only after counsel has signed off; that removes the
 *   "Draft — pending legal review" notice from both pages.
 */

/** Set to true once legal counsel has reviewed and approved both texts. */
export const LEGAL_REVIEWED = false;

export const TERMS_VERSION = "0.9-draft";
export const TERMS_EFFECTIVE_DATE = "2026-12-03";

export const PRIVACY_VERSION = "0.9-draft";
export const PRIVACY_EFFECTIVE_DATE = "2026-12-03";

/** True when the member has accepted both current versions. */
export function hasAcceptedCurrentTerms(u: { termsVersion: string | null; privacyVersion: string | null }) {
  return u.termsVersion === TERMS_VERSION && u.privacyVersion === PRIVACY_VERSION;
}

export type LegalDocumentMeta = { title: string; version: string; effectiveDate: string };

export const LEGAL_DOCUMENTS = {
  terms: { title: "Terms of Service", version: TERMS_VERSION, effectiveDate: TERMS_EFFECTIVE_DATE },
  privacy: { title: "Privacy Policy", version: PRIVACY_VERSION, effectiveDate: PRIVACY_EFFECTIVE_DATE },
} as const satisfies Record<string, LegalDocumentMeta>;

/**
 * Minimum age to hold an account. [COUNSEL REVIEW] 18 is the working default (the product hosts
 * paid-work opportunities, and 18 avoids LGPD art. 14 parental-consent rules), but the age is an open
 * legal decision. Signup requires every new member to confirm they are at least this old, and stores
 * the time and this number on their User row (ageConfirmedAt / ageConfirmedMinimum).
 */
export const MINIMUM_AGE = 18;

/**
 * Set to true once counsel has confirmed MINIMUM_AGE. Until then the age shows highlighted on the
 * Terms and Privacy pages and counts as an unresolved placeholder (so LEGAL_REVIEWED can't be set).
 */
export const MINIMUM_AGE_CONFIRMED = false;

/** Facts about the operator of the service (the data controller). */
export const LEGAL_ENTITY = {
  legalName: "[COMPANY LEGAL NAME]",
  cnpj: "[CNPJ]",
  address: "[REGISTERED ADDRESS]",
  contactEmail: "[LEGAL CONTACT EMAIL]",
  privacyEmail: "[PRIVACY CONTACT EMAIL]",
  dpoName: "[DPO NAME]",
  dpoEmail: "[DPO EMAIL]",
  moderationEmail: "[MODERATION / APPEALS EMAIL]",
  forum: "[FORUM CITY/STATE]",
  minimumAge: MINIMUM_AGE_CONFIRMED ? String(MINIMUM_AGE) : `[MINIMUM AGE: ${MINIMUM_AGE} — pending counsel review]`,
} as const;

/** Processors (operadores) that handle personal data on our behalf. Not chosen yet. */
export const PROCESSORS = {
  hosting: "[HOSTING PROVIDER]",
  hostingRegion: "[HOSTING REGION / COUNTRY]",
  database: "[DATABASE PROVIDER]",
  storage: "[FILE STORAGE PROVIDER]",
  email: "[EMAIL PROVIDER]",
  cdn: "[CDN PROVIDER, IF ANY]",
  logging: "[LOGGING / MONITORING PROVIDER, IF ANY]",
  backups: "[BACKUP PROVIDER]",
  transferMechanism: "[TRANSFER MECHANISM — e.g. ANPD standard contractual clauses]",
} as const;

/**
 * Retention periods. Only the session and token lifetimes are enforced in code today; the
 * rest must be decided by the owner (PRIV-03 / DATA-01) and then implemented.
 */
export const RETENTION = {
  /**
   * Enforced: SESSION_TTL_DAYS default in src/server/env.ts. The env var can change the real
   * lifetime per deployment; if it is set to anything other than 30, update this text too.
   */
  session: "30 days",
  /** Enforced: VERIFY_TTL_MS / RESET_TTL_MS in src/server/auth/service.ts. */
  emailVerificationLink: "48 hours",
  passwordResetLink: "1 hour",
  /**
   * Enforced: ACCOUNT_DELETION_GRACE_DAYS default in src/server/env.ts (the `erase-deleted-accounts`
   * task). If a deployment sets another value, update this text too.
   */
  deletionGracePeriod: "14 days",
  securityLogs: "[RETENTION: security and access logs — at least 6 months (Marco Civil da Internet, art. 15)]",
  expiredSessions: "[RETENTION: expired session records]",
  rateLimits: "[RETENTION: rate-limit counters]",
  emailRecords: "[RETENTION: email delivery records]",
  notifications: "[RETENTION: notifications]",
  moderation: "[RETENTION: reports and moderation decisions]",
  deactivated: "[RETENTION: deactivated accounts]",
  mediaAfterDeletion: "[RETENTION: uploaded images after account deletion]",
  backups: "[RETENTION: backups]",
} as const;

const PLACEHOLDER_RE = /^\[[^\]]+\]$/;

/** True for values still waiting for the owner, e.g. "[CNPJ]". */
export function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_RE.test(value);
}

/** Every placeholder still present in the legal configuration. Must be empty before LEGAL_REVIEWED. */
export function unresolvedPlaceholders(): string[] {
  return [LEGAL_ENTITY, PROCESSORS, RETENTION].flatMap((group) => Object.values(group).filter(isPlaceholder));
}

export const DRAFT_NOTICE = "Draft — pending legal review. This text is not yet in force.";

/** The status line shown above both legal texts, or null once they have been reviewed. */
export function legalStatusNotice(reviewed: boolean = LEGAL_REVIEWED): string | null {
  return reviewed ? null : DRAFT_NOTICE;
}

/** "2026-12-03" → "3 December 2026", independent of the server's time zone. */
export function formatLegalDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
