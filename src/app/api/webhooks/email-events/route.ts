import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { env } from "@/server/env";
import { applyEmailEvents, webhookError as fail } from "@/server/mail/email-events";
import { MAX_EVENTS, verifyBearer } from "@/server/mail/webhook-adapters";

const body = z.object({
  events: z
    .array(
      z.object({
        type: z.enum(["bounce", "complaint"]),
        email: z.string().trim().min(3).max(320).email(),
        permanent: z.boolean().optional(),
      }),
    )
    .max(MAX_EVENTS),
});

/**
 * Provider-agnostic bounce/complaint intake: POST with `Authorization: Bearer $EMAIL_WEBHOOK_SECRET`
 * and `{ events: [{ type: "bounce" | "complaint", email, permanent?: boolean }] }`.
 * Permanent bounces and complaints suppress the address; soft bounces are ignored.
 * Providers with a native endpoint post to ./[provider] instead (src/server/mail/webhook-adapters.ts).
 */
export async function POST(req: NextRequest) {
  const verdict = verifyBearer(req.headers.get("authorization"), env().EMAIL_WEBHOOK_SECRET);
  if (!verdict.ok) return verdict.status === 401 ? fail(401, "UNAUTHORIZED", "Unauthorized") : fail(403, "FORBIDDEN", "Forbidden");

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return fail(400, "INVALID", "Body must be JSON");
  }
  const parsed = body.safeParse(json);
  if (!parsed.success) return fail(400, "INVALID", "Expected { events: [{ type, email, permanent? }] }");

  return NextResponse.json(await applyEmailEvents(parsed.data.events));
}
