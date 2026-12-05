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
 * Retention periods. The first four are stated as facts. The rest are pre-filled with the periods
 * the retention jobs enforce today (docs/privacy/retention.md, constants in src/server/retention.ts
 * and src/server/jobs/schedule.ts) but stay bracketed "[TO CONFIRM: …]" placeholders until the owner
 * and counsel confirm them: drop the brackets and the "TO CONFIRM" prefix to publish a value. Changing
 * a period means changing the constant, retention.md and this text together.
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
  /** AUDIT_LOG_IP_RETENTION_DAYS (183, the Marco Civil art. 15 floor) and the AUDIT_LOG_RETENTION_DAYS default (365). */
  securityLogs:
    "[TO CONFIRM: IP addresses for 183 days (the legal minimum is 6 months, Marco Civil da Internet, art. 15); log entries for 365 days, longer while a suspension they concern is in force]",
  /** purge-expired-auth (src/server/auth/purge.ts). */
  expiredSessions: "[TO CONFIRM: 24 hours]",
  /** purge-rate-limits. */
  rateLimits: "[TO CONFIRM: until the counter's time window ends]",
  /** EMAIL_OUTBOX_RETENTION_DAYS. */
  emailRecords: "[TO CONFIRM: 30 days after the email is queued]",
  /** READ_NOTIFICATION_RETENTION_DAYS; unread notifications are kept. */
  notifications: "[TO CONFIRM: 180 days after the notification is read; unread notifications until they are read]",
  /** RESOLVED_REPORT_RETENTION_DAYS and REPORT_EVIDENCE_RETENTION_DAYS. */
  moderation: "[TO CONFIRM: 365 days after the report is resolved; the copy of the reported content for 180 days after resolution]",
  /** The ACCOUNT_DELETION_GRACE_DAYS default, then erase-deleted-accounts. */
  deactivated: "[TO CONFIRM: the 14-day deletion grace period, then erased]",
  /** eraseMedia in src/server/auth/erasure.ts (PRIV-02). */
  mediaAfterDeletion:
    "[TO CONFIRM: deleted when the account is erased; images an organization or project still shows stay with it]",
  /** Not set yet: docs/privacy/retention.md, open items. */
  backups: "[TO CONFIRM: backup retention not set yet (suggested 30 days)]",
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
  const [y = NaN, m = NaN, d = NaN] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
