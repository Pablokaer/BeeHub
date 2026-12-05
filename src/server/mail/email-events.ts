import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { suppressAddress } from "./suppression";
import { MAX_WEBHOOK_BODY_BYTES, type EmailEvent } from "./webhook-adapters";

/** Permanent bounces and complaints suppress the address; soft bounces are acknowledged and ignored. */
export async function applyEmailEvents(events: readonly EmailEvent[]): Promise<{ received: number; suppressed: number }> {
  let suppressed = 0;
  for (const e of events) {
    if (e.type === "bounce" && e.permanent !== true) continue;
    await suppressAddress(e.email, e.type === "bounce" ? "BOUNCE" : "COMPLAINT", "webhook");
    suppressed += 1;
  }
  return { received: events.length, suppressed };
}

export const webhookError = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

/** The raw body as text (signatures cover the exact bytes), or null when it is larger than the limit. */
export async function readWebhookBody(req: NextRequest): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_WEBHOOK_BODY_BYTES) return null;
  const text = await req.text();
  return Buffer.byteLength(text) > MAX_WEBHOOK_BODY_BYTES ? null : text;
}
