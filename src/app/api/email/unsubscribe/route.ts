import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/server/env";
import { handleApi } from "@/server/http";
import { unsubscribeWithToken } from "@/server/mail/unsubscribe";

/**
 * RFC 8058 one-click unsubscribe, the URL in the `List-Unsubscribe` header of notification digests.
 * Mailbox providers POST `List-Unsubscribe=One-Click` here, without cookies and from their own
 * servers, so there is deliberately no session and no origin check: the signed token in `?token=` is
 * the whole authorization, and it can only turn email off for one member (src/server/mail/unsubscribe.ts).
 * Idempotent: repeating the request succeeds and changes nothing. The token never reaches the logs
 * (`token=` is redacted).
 */
export async function POST(req: NextRequest) {
  return handleApi(async () => {
    const result = await unsubscribeWithToken(req.nextUrl.searchParams.get("token"));
    if (!result.ok) return NextResponse.json({ error: { code: "INVALID", message: "This unsubscribe link is invalid or has expired." } }, { status: 400 });
    return NextResponse.json({ unsubscribed: true, scope: result.scope });
  });
}

/**
 * A mail client that opens the header URL in a browser instead of POSTing: GET never changes anything
 * (link scanners prefetch URLs), so it goes to the page that asks for one click.
 */
export async function GET(req: NextRequest) {
  const target = new URL("/unsubscribe", env().APP_URL);
  const token = req.nextUrl.searchParams.get("token");
  if (token) target.searchParams.set("token", token.slice(0, 256));
  return NextResponse.redirect(target, 303);
}
