import { NextResponse, type NextRequest } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "@/server/env";
import { suppressAddress } from "@/server/mail/suppression";

const body = z.object({
  events: z
    .array(
      z.object({
        type: z.enum(["bounce", "complaint"]),
        email: z.string().trim().min(3).max(320).email(),
        permanent: z.boolean().optional(),
      }),
    )
    .max(1000),
});

const sha256 = (v: string) => createHash("sha256").update(v).digest();
const fail = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

/**
 * Provider-agnostic bounce/complaint intake: POST with `Authorization: Bearer $EMAIL_WEBHOOK_SECRET`
 * and `{ events: [{ type: "bounce" | "complaint", email, permanent?: boolean }] }`.
 * Permanent bounces and complaints suppress the address; soft bounces are ignored.
 */
export async function POST(req: NextRequest) {
  const secret = env().EMAIL_WEBHOOK_SECRET;
  if (!secret) return fail(403, "FORBIDDEN", "Forbidden");
  const header = req.headers.get("authorization");
  const match = header ? /^Bearer\s+(.+)$/i.exec(header) : null;
  if (!match) return fail(401, "UNAUTHORIZED", "Unauthorized");
  // Compare fixed-length digests so neither content nor length of the secret leaks through timing.
  if (!timingSafeEqual(sha256(match[1]!), sha256(secret))) return fail(403, "FORBIDDEN", "Forbidden");

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return fail(400, "INVALID", "Body must be JSON");
  }
  const parsed = body.safeParse(json);
  if (!parsed.success) return fail(400, "INVALID", "Expected { events: [{ type, email, permanent? }] }");

  let suppressed = 0;
  for (const e of parsed.data.events) {
    if (e.type === "bounce" && e.permanent !== true) continue;
    await suppressAddress(e.email, e.type === "bounce" ? "BOUNCE" : "COMPLAINT", "webhook");
    suppressed += 1;
  }
  return NextResponse.json({ received: parsed.data.events.length, suppressed });
}
