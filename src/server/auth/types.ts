import type { SiteRole, UserStatus } from "@/generated/prisma/enums";

/** The authenticated user performing an operation. Services receive this explicitly. */
export type Actor = {
  id: string;
  username: string;
  role: SiteRole;
  status: UserStatus;
  emailVerified: boolean;
  /**
   * When the current session last confirmed a second factor (sign-in or step-up); null or absent
   * otherwise, and always null once two-factor authentication is turned off. Staff tools require it
   * to be recent (see hasRecentTwoFactor).
   */
  twoFactorVerifiedAt?: Date | null;
};

/** Actor plus the minimal profile data the UI shell needs. Never contains secrets. */
export type Viewer = Actor & {
  email: string;
  displayName: string;
  avatarKey: string | null;
  /** Catalog illustration id (see src/lib/art-catalog.ts); never set together with avatarKey. */
  avatarArt: string | null;
  headline: string | null;
  /** Whether the account has a confirmed authenticator (staff are prompted until it does). */
  twoFactorEnabled: boolean;
  /** Saved interface language (`User.locale`, see src/lib/i18n/locales.ts); null or absent: no preference. */
  locale?: string | null | undefined;
};

export type RequestContext = {
  ip?: string | null | undefined;
  userAgent?: string | null | undefined;
  /** Bot-challenge token submitted with the form (see src/server/security/turnstile.ts). */
  challengeToken?: string | null | undefined;
};

export const isStaff = (a: Pick<Actor, "role"> | null | undefined) => a?.role === "ADMIN" || a?.role === "MODERATOR";

/** Staff must have entered a second factor this recently to use moderation tools and staff-only access. */
export const STAFF_REAUTH_MINUTES = 15;

export function hasRecentTwoFactor(a: Pick<Actor, "twoFactorVerifiedAt"> | null | undefined, now = Date.now()) {
  const at = a?.twoFactorVerifiedAt;
  return !!at && now - at.getTime() < STAFF_REAUTH_MINUTES * 60_000 && at.getTime() <= now + 60_000;
}

/** Staff who confirmed a second factor recently: the only actors granted staff powers. */
export const hasStaffAccess = (a: Pick<Actor, "role" | "twoFactorVerifiedAt"> | null | undefined) => isStaff(a) && hasRecentTwoFactor(a);
