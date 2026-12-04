import { NextResponse, type NextRequest } from "next/server";
import { gatedEntityFor, isEntityVisible } from "@/server/entity-gate";
import { logger } from "@/server/logger";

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

/**
 * A path no route matches: rewriting to it renders the app's not-found page with a 404
 * status (see src/server/entity-gate.ts for why the pages can't set it themselves).
 */
const NOT_FOUND_PATH = "/_entity-not-found";

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PROTECTED.some((re) => re.test(pathname)) && !req.cookies.get("ch_session")) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(url);
  }
  const entity = gatedEntityFor(pathname);
  if (entity) {
    try {
      if (!(await isEntityVisible(entity, req.cookies.get("ch_session")?.value))) {
        const url = req.nextUrl.clone();
        url.pathname = NOT_FOUND_PATH;
        return NextResponse.rewrite(url);
      }
    } catch (err) {
      // Fail open: the page runs the same checks and still renders not-found (under a 200).
      logger.error("proxy.entity_gate_failed", { pathname, err });
    }
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
