/** Correlation header: set by the proxy (or an upstream load balancer) and echoed on the response. */
export const REQUEST_ID_HEADER = "x-request-id";

// Ids from upstream are kept only when they look like an id: no spaces, quotes or newlines that
// could forge log lines, and short enough to index.
const SAFE_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/** The incoming request id when it is safe to reuse, otherwise a new random one. */
export function requestIdFrom(incoming: string | null | undefined): string {
  return incoming && SAFE_ID.test(incoming) ? incoming : crypto.randomUUID();
}
