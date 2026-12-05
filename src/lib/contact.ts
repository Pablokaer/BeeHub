/**
 * Where people reach the operator (LAUNCH-10): one address per channel, read from the environment so
 * every deployment sets its own. Only `SUPPORT_EMAIL` is needed; the abuse, privacy and security
 * addresses fall back to it when unset. Production refuses to start without a real `SUPPORT_EMAIL`
 * (src/server/env.ts). Pure: callers pass the parsed environment (`resolveContactAddresses(env())`).
 */

export type ContactChannel = "support" | "abuse" | "privacy" | "security";
export type ContactAddresses = Record<ContactChannel, string>;

/** Shown in development and test environments that set no address. Never accepted in production. */
export const DEFAULT_SUPPORT_EMAIL = "support@beehub.local";

export type ContactEnv = {
  SUPPORT_EMAIL?: string;
  ABUSE_EMAIL?: string;
  PRIVACY_EMAIL?: string;
  SECURITY_EMAIL?: string;
};

/** The environment variable behind each channel. */
export const CONTACT_ENV_VARS: Record<ContactChannel, keyof ContactEnv> = {
  support: "SUPPORT_EMAIL",
  abuse: "ABUSE_EMAIL",
  privacy: "PRIVACY_EMAIL",
  security: "SECURITY_EMAIL",
};

export function resolveContactAddresses(source: ContactEnv): ContactAddresses {
  const support = source.SUPPORT_EMAIL?.trim() || DEFAULT_SUPPORT_EMAIL;
  const pick = (v: string | undefined) => v?.trim() || support;
  return { support, abuse: pick(source.ABUSE_EMAIL), privacy: pick(source.PRIVACY_EMAIL), security: pick(source.SECURITY_EMAIL) };
}

/** Categories of the contact form (the `SupportCategory` enum), with the channel each one is routed to. */
export const SUPPORT_CATEGORIES = {
  SUPPORT: { label: "Help with BeeHub", channel: "support" },
  ACCOUNT_RECOVERY: { label: "I can't get into my account", channel: "support" },
  ABUSE: { label: "Report abuse or harassment", channel: "abuse" },
  TAKEDOWN: { label: "Content removal request (takedown notice)", channel: "abuse" },
  PRIVACY: { label: "Privacy or personal data request (LGPD)", channel: "privacy" },
  SECURITY: { label: "Security vulnerability report", channel: "security" },
} as const satisfies Record<string, { label: string; channel: ContactChannel }>;

export type SupportCategoryKey = keyof typeof SUPPORT_CATEGORIES;

/** Categories whose request must name the page or content concerned. */
export const URL_REQUIRED_CATEGORIES: readonly SupportCategoryKey[] = ["TAKEDOWN"];

/** What a content removal request has to contain for the team to act on it (shown on /contact). */
export const TAKEDOWN_CHECKLIST = [
  "The exact link (URL) of each post, comment, profile, project or message you want removed. Requests without a link that identifies the content can't be acted on.",
  "Why it should be removed: which right it infringes (copyright, privacy, image, honour) or which rule of the Terms it breaks.",
  "Your relationship to the content: the person shown or named, the rights holder, or someone acting for them (say on whose behalf).",
  "For intimate images or videos shared without consent, say so: they are removed on notice from the person shown or their legal representative, without a court order (Marco Civil da Internet, art. 21).",
  "Depending on the content, we may need a court order before removing it (Marco Civil da Internet, art. 19). If you have one, describe it and say how we can check it.",
  "A statement that the information you give is accurate, and an email address where we can reach you.",
] as const;
