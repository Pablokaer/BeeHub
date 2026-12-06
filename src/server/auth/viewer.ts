import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { isLocale, LOCALE_COOKIE } from "@/lib/i18n/locales";
import { env } from "../env";
import { setLocaleCookie } from "../locale-cookie";
import { clientIpFrom } from "../security/client-ip";
import { UnauthenticatedError } from "../errors";
import { assertVerified } from "./verified";
import { sessionCookieSecure } from "./cookie-security";
import { createSession, deleteSessionByToken, resolveSession } from "./service";
import { hasRecentTwoFactor, isStaff, type RequestContext, type Viewer } from "./types";

export const SESSION_COOKIE = "ch_session";
/** Pending second sign-in step (see issueLoginChallenge). Not a session: it only lets its holder submit a code. */
export const TWO_FACTOR_COOKIE = "ch_2fa";

/** Current session and viewer for this request (deduplicated per render with React cache). */
const getCurrentSession = cache(async () => {
  // Everything downstream of the viewer is per-request (personalized, time-dependent).
  await connection();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token || token.length > 100) return null;
  return resolveSession(token);
});

/** Current viewer for this request (deduplicated per render with React cache). */
export const getViewer = cache(async (): Promise<Viewer | null> => (await getCurrentSession())?.viewer ?? null);

/** Id of the session this request runs in (for "keep this session" when revoking the others). */
export async function getSessionId(): Promise<string | null> {
  return (await getCurrentSession())?.session.id ?? null;
}

/** For pages: redirects to login when signed out. */
export async function requireViewerPage(next?: string): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  return viewer;
}

/** For actions and route handlers: throws instead of redirecting. */
export async function requireViewer(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) throw new UnauthenticatedError();
  return viewer;
}

/** Publishing operations require a verified email (configurable). */
export async function requireVerifiedViewer(): Promise<Viewer> {
  const viewer = await requireViewer();
  assertVerified(viewer);
  return viewer;
}

/**
 * For staff-only pages: a 404 for everyone else, then the enrolment page while the account has no
 * second factor, then the step-up page when the session's last code is older than the staff window.
 */
export async function requireStaffPage(path: string): Promise<Viewer> {
  const viewer = await requireViewerPage(path);
  if (!isStaff(viewer)) notFound();
  if (!viewer.twoFactorEnabled) redirect("/settings/security?required=staff");
  if (!hasRecentTwoFactor(viewer)) redirect(`/moderation/verify?next=${encodeURIComponent(path)}`);
  return viewer;
}

export { assertVerified };

export async function getRequestContext(): Promise<RequestContext> {
  const h = await headers();
  return {
    ip: clientIpFrom(h.get("x-forwarded-for"), env().TRUSTED_PROXY_HOPS),
    userAgent: h.get("user-agent"),
  };
}

export async function getSessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

/**
 * Starts a fresh session after a password check (sign-in, sign-up, reset, or a credential change
 * that rotates the current session). The session this browser carried before is deleted.
 * `twoFactorVerified`: the sign-in included a second factor.
 */
export async function startSession(userId: string, opts: { twoFactorVerified?: boolean | undefined } = {}) {
  const ctx = await getRequestContext();
  const jar = await cookies();
  // A language picked in this browser (the switcher's cookie) is kept for a member who saved none. Not
  // Accept-Language: saving a guess would freeze it and override a later switch made while signed out.
  const picked = jar.get(LOCALE_COOKIE)?.value;
  const adoptLocale = isLocale(picked) ? picked : null;
  const { token, cookieExpiresAt, locale } = await createSession(userId, ctx, { ...opts, previousToken: jar.get(SESSION_COOKIE)?.value, adoptLocale });
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: sessionCookieSecure(env().NODE_ENV, env().APP_URL),
    path: "/",
    expires: cookieExpiresAt,
  });
  // A language saved on another device (or just adopted from this browser) follows the member here (and stays after signing out).
  if (isLocale(locale)) await setLocaleCookie(locale);
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await deleteSessionByToken(token);
  jar.delete(SESSION_COOKIE);
}

export async function setLoginChallengeCookie(token: string, expiresAt: Date) {
  (await cookies()).set(TWO_FACTOR_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: sessionCookieSecure(env().NODE_ENV, env().APP_URL),
    path: "/login",
    expires: expiresAt,
  });
}

export async function getLoginChallengeToken() {
  const token = (await cookies()).get(TWO_FACTOR_COOKIE)?.value;
  return token && token.length <= 100 ? token : null;
}

export async function clearLoginChallengeCookie() {
  (await cookies()).delete({ name: TWO_FACTOR_COOKIE, path: "/login" });
}
