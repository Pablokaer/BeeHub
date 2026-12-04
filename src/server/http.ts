import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { ForbiddenError, isAppError } from "./errors";
import { logger } from "./logger";
import { runWithContext } from "./observability/context";
import { reportError } from "./observability/reporter";
import { incomingRequestId, outcomeOf, recordRequest, withRequestIdHeader } from "./observability/request";

/**
 * Uniform JSON error envelope for route handlers: { error: { code, message, fields? } }. Also runs
 * the handler in a request context (its log lines carry `requestId`, echoed as `x-request-id`),
 * counts it in the request metrics and reports unhandled errors.
 */
export async function handleApi(fn: () => Promise<Response>): Promise<Response> {
  const requestId = await incomingRequestId();
  const startedAt = performance.now();
  return runWithContext({ requestId }, async () => {
    let res: Response;
    try {
      res = await fn();
    } catch (e) {
      // Let Next.js handle its own control-flow signals (e.g. bailing out of prerendering).
      unstable_rethrow(e);
      if (isAppError(e)) {
        res = NextResponse.json({ error: { code: e.code, message: e.message, fields: e.fieldErrors } }, { status: e.status });
      } else {
        logger.error("api.unhandled", { err: e });
        await reportError(e, { source: "api", event: "api.unhandled" });
        res = NextResponse.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 });
      }
    }
    recordRequest("api", outcomeOf(res.status), startedAt);
    return withRequestIdHeader(res, requestId);
  });
}

/**
 * CSRF defence for cookie-authenticated mutations in route handlers (server actions
 * get the same check from Next.js): the Origin must match the Host.
 */
export function assertSameOrigin(req: NextRequest) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) throw new ForbiddenError("Cross-site request blocked.");
  try {
    if (new URL(origin).host !== host) throw new ForbiddenError("Cross-site request blocked.");
  } catch {
    throw new ForbiddenError("Cross-site request blocked.");
  }
}
