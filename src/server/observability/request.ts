import "server-only";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { REQUEST_ID_HEADER, requestIdFrom } from "@/lib/request-id";
import { requestDuration, requestsTotal } from "./metrics";

/**
 * The id of the request being handled: the `x-request-id` header the proxy set (pages and server
 * actions) or that the client or load balancer sent (route handlers, which the proxy skips), when it
 * is safe to reuse. Outside a request (tests, scripts) a new id.
 */
export async function incomingRequestId(): Promise<string> {
  try {
    return requestIdFrom((await headers()).get(REQUEST_ID_HEADER));
  } catch (e) {
    // Prerendering signals must reach Next.js; "called outside a request scope" falls through.
    unstable_rethrow(e);
    return requestIdFrom(null);
  }
}

export type Outcome = "ok" | "client_error" | "server_error";

export const outcomeOf = (status: number): Outcome => (status >= 500 ? "server_error" : status >= 400 ? "client_error" : "ok");

/** Counts a route handler or server action call and records its duration. */
export function recordRequest(kind: "api" | "action", outcome: Outcome, startedAt: number) {
  requestsTotal.inc({ kind, outcome });
  requestDuration.observe({ kind }, (performance.now() - startedAt) / 1000);
}

/** Echoes the request id on the response. Some responses (Response.redirect) have immutable headers. */
export function withRequestIdHeader(res: Response, requestId: string): Response {
  try {
    if (!res.headers.has(REQUEST_ID_HEADER)) res.headers.set(REQUEST_ID_HEADER, requestId);
  } catch {
    // Immutable headers: the id is still in the logs.
  }
  return res;
}
