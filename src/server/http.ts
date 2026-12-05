import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { ForbiddenError, isAppError, PayloadTooLargeError, ValidationError } from "./errors";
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

/**
 * Reads a request body of at most `maxBytes` without ever holding more than that: a declared
 * `Content-Length` above the limit is rejected before any byte is read, and a body sent without
 * one (chunked) or with a false one is counted as it streams in and rejected at the limit. Unread
 * bytes are left to the server, which closes the connection after the error response.
 */
export async function readBodyWithLimit(req: Request, maxBytes: number, tooLarge: string): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (!Number.isFinite(declared) || declared > maxBytes) throw new PayloadTooLargeError(tooLarge);
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new PayloadTooLargeError(tooLarge);
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** `req.formData()` with the size limit of `readBodyWithLimit`; a malformed body is a validation error. */
export async function readFormDataWithLimit(req: Request, maxBytes: number, tooLarge: string): Promise<FormData> {
  const body = await readBodyWithLimit(req, maxBytes, tooLarge);
  try {
    return await new Response(body, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw new ValidationError("The upload could not be read. Please try again.");
  }
}
