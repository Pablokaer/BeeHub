import "server-only";
import { NextResponse } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { ForbiddenError, isAppError } from "./errors";
import { logger } from "./logger";
import { env, originOf, type Env } from "./env";

/** Uniform JSON error envelope for route handlers: { error: { code, message, fields? } }. */
export async function handleApi(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    // Let Next.js handle its own control-flow signals (e.g. bailing out of prerendering).
    unstable_rethrow(e);
    if (isAppError(e)) {
      return NextResponse.json({ error: { code: e.code, message: e.message, fields: e.fieldErrors } }, { status: e.status });
    }
    logger.error("api.unhandled", { err: e });
    return NextResponse.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 });
  }
}

/** Origins a cookie-authenticated mutation may come from: APP_URL plus ALLOWED_ORIGINS. */
export function trustedOrigins(config: Pick<Env, "APP_URL" | "ALLOWED_ORIGINS"> = env()): Set<string> {
  return new Set([originOf(config.APP_URL), ...config.ALLOWED_ORIGINS].filter((o): o is string => !!o));
}

/**
 * CSRF defence for cookie-authenticated mutations in route handlers (server actions
 * get the same check from Next.js): the Origin must be the configured site origin
 * (APP_URL, or one of ALLOWED_ORIGINS). Host and X-Forwarded-Host are not consulted,
 * since a client or a misconfigured proxy can set them.
 */
export function assertSameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  const normalized = origin ? originOf(origin) : null;
  if (!normalized || !trustedOrigins().has(normalized)) throw new ForbiddenError("Cross-site request blocked.");
}
