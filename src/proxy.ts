import { NextResponse, type NextRequest } from "next/server";
import { challengeConfigured } from "@/lib/challenge";
import { buildCsp } from "@/lib/csp";

/**
 * Optimistic auth gate: signed-out visitors hitting member-only pages are redirected
 * to /login before rendering. The real check (session lookup) still happens on the
 * server in every page, action and route handler.
 */
const PROTECTED = [
  /^\/analytics(?:\/|$)/,
  /^\/feed/,
  /^\/network/,
  /^\/messages/,
  /^\/notifications/,
  /^\/my-projects/,
  /^\/applications/,
  /^\/saved/,
  /^\/settings/,
  /^\/profile\/edit/,
  /^\/moderation/,
  /^\/projects\/new/,
  /^\/projects\/[^/]+\/manage/,
  /^\/orgs\/new/,
  /^\/orgs\/[^/]+\/manage/,
  /^\/opportunities\/new/,
  /^\/opportunities\/manage/,
  /^\/opportunities\/[^/]+\/edit/,
];

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PROTECTED.some((re) => re.test(pathname)) && !req.cookies.get("ch_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }
  const res = NextResponse.next();
  // next.config.ts sets the CSP at build time; the bot challenge is switched on at run time, so its
  // provider is added here (a header set by the proxy replaces the one from next.config.ts).
  if (challengeConfigured(process.env)) {
    res.headers.set("Content-Security-Policy", buildCsp({ dev: process.env.NODE_ENV !== "production", challenge: true }));
  }
  return res;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
