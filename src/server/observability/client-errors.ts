import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { CLIENT_ERROR_BOUNDARIES, CLIENT_ERROR_KINDS, CLIENT_ERROR_LIMITS as L } from "@/lib/client-errors";
import { ValidationError } from "../errors";
import { logger } from "../logger";
import { RATE_RULES, rateLimit } from "../security/rate-limit";
import { reportError } from "./reporter";

/** Largest request body accepted by POST /api/client-errors, in bytes. */
export const CLIENT_ERROR_MAX_BYTES = 8 * 1024;

/** Thrown when the body is larger than CLIENT_ERROR_MAX_BYTES (the route answers 413). */
export class PayloadTooLargeError extends Error {}

const schema = z.object({
  kind: z.enum(CLIENT_ERROR_KINDS),
  name: z.string().trim().min(1).max(L.name).regex(/^[\w.$ -]+$/),
  message: z.string().max(L.message),
  stack: z.string().max(L.stack).optional(),
  digest: z.string().regex(/^[\w-]{1,100}$/).optional(),
  section: z.string().regex(/^\/[a-z0-9-]{0,40}$/).optional(),
  boundary: z.enum(CLIENT_ERROR_BOUNDARIES).optional(),
});

export type ClientErrorReport = z.infer<typeof schema>;

/** Reads the body as text, refusing more than `max` bytes without buffering the rest. */
export async function readBodyCapped(req: Request, max = CLIENT_ERROR_MAX_BYTES): Promise<string> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new PayloadTooLargeError();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Validates a browser report. Unknown fields are dropped; anything malformed is a ValidationError. */
export function parseClientError(text: string): ClientErrorReport {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ValidationError("Invalid error report.");
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ValidationError("Invalid error report.");
  return parsed.data;
}

/**
 * Per client address (hashed, so no address is stored) when TRUSTED_PROXY_HOPS lets us know it,
 * otherwise one site-wide budget. Over the limit the report is refused with 429.
 */
export async function limitClientErrors(ip: string | undefined) {
  if (ip) await rateLimit("clientError", createHash("sha256").update(ip).digest("hex").slice(0, 32));
  else await rateLimit("clientError", "*", RATE_RULES.clientErrorGlobal);
}

/**
 * Logs the browser error as `client.error` and hands it to the error reporter (source `client`),
 * which scrubs message and stack again with the server's log scrubber. Tags are the kind, the error
 * boundary and the site section; the report never carries the user, the full path or the page.
 */
export async function captureClientError(r: ClientErrorReport) {
  const err = Object.assign(new Error(r.message), { name: r.name, stack: r.stack ?? "" }, r.digest ? { digest: r.digest } : {});
  const tags = { kind: r.kind, ...(r.boundary ? { boundary: r.boundary } : {}), ...(r.section ? { section: r.section } : {}) };
  logger.error("client.error", { err, ...(r.digest ? { digest: r.digest } : {}), ...tags });
  await reportError(err, { source: "client", event: "client.error", tags });
}
