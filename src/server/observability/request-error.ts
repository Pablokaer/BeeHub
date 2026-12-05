import "server-only";
import type { Instrumentation } from "next";
import { REQUEST_ID_HEADER, requestIdFrom } from "@/lib/request-id";
import { logger } from "../logger";
import { runWithContext } from "./context";
import { reportError, type ErrorSource } from "./reporter";

type Args = Parameters<Instrumentation.onRequestError>;

const SOURCES: Record<Args[2]["routeType"], ErrorSource> = { render: "render", route: "api", action: "action", proxy: "render" };

/**
 * Errors Next.js caught itself (thrown while rendering a page, or escaping a route handler or action
 * that does not use handleApi/runAction): logged as `request.unhandled` with the proxy's request id and
 * reported. The log keeps the path without its query string; the report only the method and the
 * route pattern. Headers, cookies and the body are never kept.
 */
export async function captureRequestError(err: Args[0], request: Args[1], context: Args[2]) {
  const header = request.headers[REQUEST_ID_HEADER];
  const requestId = requestIdFrom(Array.isArray(header) ? header[0] : header);
  // The route pattern, not the concrete path: paths can hold usernames, handles or ids.
  const tags = {
    method: request.method,
    routePath: context.routePath,
    routeType: context.routeType,
    ...(context.renderSource ? { renderSource: context.renderSource } : {}),
  };
  await runWithContext({ requestId }, async () => {
    logger.error("request.unhandled", { err, path: request.path.split("?")[0] ?? "", ...tags });
    await reportError(err, { source: SOURCES[context.routeType] ?? "render", event: "request.unhandled", tags });
  });
}
