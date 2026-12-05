import { NextResponse, type NextRequest } from "next/server";
import { challengeConfigured } from "@/lib/challenge";
import { buildCsp, createNonce, cspHeaderName, REPORTING_ENDPOINTS } from "@/lib/csp";
import { REQUEST_ID_HEADER, requestIdFrom } from "@/lib/request-id";
import { gatedEntityFor, isEntityVisible } from "@/server/entity-gate";
import { logger } from "@/server/logger";
import { siteIndexable } from "@/server/seo";

/**
 * Request ids: every page and server action request gets an `x-request-id` (the incoming one when it
 * is safe to reuse, e.g. from a load balancer), passed on as a request header so server code logs it
 * (see runAction and instrumentation.ts), and echoed on the response (redirects and rewrites too).
 *
 * Per-request Content Security Policy: a fresh nonce goes into the CSP header on both the
 * request (Next.js reads it from there and stamps it on its inline scripts while rendering)
 * and the response (the browser enforces it), with the Reporting-Endpoints header that sends
 * violations to /api/csp-report. See `src/lib/csp.ts`.
 *
 * Search engines: SITE_INDEXABLE=false (staging) adds `X-Robots-Tag: noindex` to every response.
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
  /^\/admin(?:\/|$)/,
  /^\/projects\/new/,
  /^\/projects\/[^/]+\/manage/,
  /^\/orgs\/new/,
  /^\/orgs\/[^/]+\/manage/,
  /^\/opportunities\/new/,
  /^\/opportunities\/manage/,
  /^\/opportunities\/[^/]+\/edit/,
];

/**
 * A path no route matches: rewriting to it renders the app's not-found page with a 404
 * status (see src/server/entity-gate.ts for why the pages can't set it themselves).
 */
const NOT_FOUND_PATH = "/_entity-not-found";

export async function proxy(req: NextRequest) {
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

  // Both the normal response and the not-found rewrite render a page, so both carry the nonce.
  const header = cspHeaderName();
  // The bot challenge (Cloudflare Turnstile) is switched on at run time by its keys.
  const csp = buildCsp(createNonce(), {
    isDev: process.env.NODE_ENV === "development",
    challenge: challengeConfigured(process.env),
  });
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set(header, csp);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  const init = { request: { headers: requestHeaders } };

  let res = NextResponse.next(init);
  const entity = gatedEntityFor(pathname);
  if (entity) {
    try {
      if (!(await isEntityVisible(entity, req.cookies.get("ch_session")?.value))) {
        const url = req.nextUrl.clone();
        url.pathname = NOT_FOUND_PATH;
        res = NextResponse.rewrite(url, init);
      }
    } catch (err) {
      // Fail open: the page runs the same checks and still renders not-found (under a 200).
      logger.error("proxy.entity_gate_failed", { pathname, requestId, err });
    }
  }
  res.headers.set(header, csp);
  res.headers.set("Reporting-Endpoints", REPORTING_ENDPOINTS);
  res.headers.set(REQUEST_ID_HEADER, requestId);
  // Staging and previews (SITE_INDEXABLE=false): keep every page out of search results, even
  // ones reached through links that robots.txt can't stop.
  if (!siteIndexable()) res.headers.set("X-Robots-Tag", "noindex, nofollow");
  return res;
}

// Route handlers (/api) are skipped: proxying them would buffer request bodies (uploads) in memory.
// handleApi gives them a request id instead.
export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
