import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/server/env";
import { ForbiddenError, ValidationError } from "@/server/errors";
import { assertSameOrigin, handleApi } from "@/server/http";
import { clientIpFrom } from "@/server/security/client-ip";
import { captureClientError, limitClientErrors, parseClientError, PayloadTooLargeError, readBodyCapped } from "@/server/observability/client-errors";

/**
 * Browser error reports from src/instrumentation-client.ts and the error boundaries
 * (src/lib/client-errors.ts). Anyone may report, signed in or not, but only from the site itself:
 * the Origin must be APP_URL or one of ALLOWED_ORIGINS, a `Sec-Fetch-Site` other than same-origin is
 * refused, and the body must be JSON of at most 8 KB. Reports are rate-limited, validated, scrubbed
 * and handed to the error reporter; the response is 204 with no body. See docs/OBSERVABILITY.md.
 */
export async function POST(req: NextRequest) {
  return handleApi(async () => {
    assertSameOrigin(req);
    const fetchSite = req.headers.get("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin") throw new ForbiddenError("Cross-site request blocked.");
    if (!/^application\/json\b/i.test(req.headers.get("content-type") ?? "")) throw new ValidationError("Send the report as JSON.");
    let text: string;
    try {
      text = await readBodyCapped(req);
    } catch (e) {
      if (e instanceof PayloadTooLargeError) return NextResponse.json({ error: { code: "VALIDATION", message: "Report too large." } }, { status: 413 });
      throw e;
    }
    const report = parseClientError(text);
    await limitClientErrors(clientIpFrom(req.headers.get("x-forwarded-for"), env().TRUSTED_PROXY_HOPS));
    await captureClientError(report);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  });
}
