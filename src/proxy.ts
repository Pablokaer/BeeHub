import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_ID_HEADER, requestIdFrom } from "@/lib/request-id";

/**
 * Request ids: every page and server action request gets an `x-request-id` (the incoming one when it
 * is safe to reuse, e.g. from a load balancer), passed on as a request header so server code logs it
 * (see runAction and instrumentation.ts), and echoed on the response.
 *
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
  const requestId = requestIdFrom(req.headers.get(REQUEST_ID_HEADER));
  const { pathname, search } = req.nextUrl;
  if (PROTECTED.some((re) => re.test(pathname)) && !req.cookies.get("ch_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    const res = NextResponse.redirect(url);
    res.headers.set(REQUEST_ID_HEADER, requestId);
    return res;
  }
  const headers = new Headers(req.headers);
  headers.set(REQUEST_ID_HEADER, requestId);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set(REQUEST_ID_HEADER, requestId);
  return res;
}

// Route handlers (/api) are skipped: proxying them would buffer request bodies (uploads) in memory.
// handleApi gives them a request id instead.
export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
