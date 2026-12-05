import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/server/env";
import { applyEmailEvents, readWebhookBody, webhookError as fail } from "@/server/mail/email-events";
import { emailWebhookAdapter } from "@/server/mail/webhook-adapters";

/**
 * Native bounce/complaint endpoint for a provider (`postmark`, `resend`): verifies the provider's own
 * credentials, maps its payload and suppresses permanent bounces and complaints. Notifications of other
 * kinds are acknowledged with 200 so the provider does not retry them. See README, "Production email".
 */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/webhooks/email-events/[provider]">) {
  const { provider } = await ctx.params;
  const adapter = emailWebhookAdapter(provider);
  if (!adapter) return fail(404, "NOT_FOUND", "Unknown provider");

  const rawBody = await readWebhookBody(req);
  if (rawBody === null) return fail(413, "TOO_LARGE", "Body too large");

  const { EMAIL_WEBHOOK_SECRET, EMAIL_WEBHOOK_SIGNING_SECRET } = env();
  const verdict = adapter.verify({ headers: req.headers, rawBody, secrets: { EMAIL_WEBHOOK_SECRET, EMAIL_WEBHOOK_SIGNING_SECRET }, nowMs: Date.now() });
  if (!verdict.ok) return verdict.status === 401 ? fail(401, "UNAUTHORIZED", "Unauthorized") : fail(403, "FORBIDDEN", "Forbidden");

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return fail(400, "INVALID", "Body must be JSON");
  }
  const events = adapter.map(json);
  if (!events) return fail(400, "INVALID", "Unrecognized payload");

  return NextResponse.json(await applyEmailEvents(events));
}
