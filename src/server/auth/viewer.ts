import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { env } from "../env";
import { clientIpFrom } from "../security/client-ip";
import { EmailNotVerifiedError, UnauthenticatedError } from "../errors";
import { assertRecentAuth, createSession, deleteSessionByToken, resolveSession } from "./service";
import type { RequestContext, Viewer } from "./types";

export const SESSION_COOKIE = "ch_session";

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

/**
 * For sensitive actions that don't ask for the password inline (staff actions, 2FA changes):
 * throws ReauthRequiredError unless this session checked the password within REAUTH_WINDOW_MINUTES.
 */
export async function requireRecentAuth(): Promise<{ viewer: Viewer; sessionId: string }> {
  const current = await getCurrentSession();
  if (!current) throw new UnauthenticatedError();
  assertRecentAuth(current.session);
  return { viewer: current.viewer, sessionId: current.session.id };
}

/** For pages behind requireRecentAuth: sends the viewer to confirm their password, then back to `next`. */
export async function requireRecentAuthPage(next: string): Promise<Viewer> {
  const current = await getCurrentSession();
  if (!current) redirect(`/login?next=${encodeURIComponent(next)}`);
  try {
    assertRecentAuth(current.session);
  } catch {
    redirect(`/confirm-password?next=${encodeURIComponent(next)}`);
  }
  return current.viewer;
}

/** Publishing operations require a verified email (configurable). */
export async function requireVerifiedViewer(): Promise<Viewer> {
  const viewer = await requireViewer();
  assertVerified(viewer);
  return viewer;
}

export function assertVerified(viewer: Pick<Viewer, "emailVerified">) {
  if (env().REQUIRE_EMAIL_VERIFICATION && !viewer.emailVerified) throw new EmailNotVerifiedError();
}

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
 */
export async function startSession(userId: string) {
  const ctx = await getRequestContext();
  const jar = await cookies();
  const { token, cookieExpiresAt } = await createSession(userId, ctx, jar.get(SESSION_COOKIE)?.value);
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env().NODE_ENV === "production",
    path: "/",
    expires: cookieExpiresAt,
  });
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await deleteSessionByToken(token);
  jar.delete(SESSION_COOKIE);
}
