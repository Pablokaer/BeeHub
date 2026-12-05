"use server";

import { randomBytes } from "node:crypto";
import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { supportRequestSchema } from "@/lib/validation";
import { parseForm, runAction } from "@/server/action-utils";
import { getRequestContext, requireViewer } from "@/server/auth/viewer";
import { checkBot } from "@/server/security/bot-check";
import { setSupportRequestHandled, submitSupportRequest, supportReference } from "@/server/support";
import { ValidationError } from "@/server/errors";
import { logger } from "@/server/logger";

const received = (ref: string, email: string) =>
  `Thanks, we received your message (reference ${ref}). We'll reply to ${email}. Nothing is sent to that address until a person answers, so keep an eye on your inbox.`;

/** The public contact form: no account needed. Bot check first, then the rate limits in submitSupportRequest. */
export async function submitSupportRequestAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await getRequestContext();
    const bot = await checkBot(formData, ctx);
    const input = parseForm(supportRequestSchema, formData);
    if (!bot.ok) {
      // A honeypot hit gets the same answer as a real message, so the bot learns nothing; nothing is stored.
      if (bot.reason === "honeypot") {
        logger.info("support.bot_rejected", { reason: bot.reason });
        return { ok: true, message: received(randomBytes(4).toString("hex").toUpperCase(), input.email) };
      }
      throw new ValidationError("We couldn't confirm you're not a bot. Please try again.");
    }
    const { id } = await submitSupportRequest(input, ctx);
    return { ok: true, message: received(supportReference(id), input.email) };
  });
}

/** Staff: marks a contact form request handled, or opens it again. */
export async function setSupportRequestHandledAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await setSupportRequestHandled(viewer, String(formData.get("requestId") ?? ""), formData.get("handled") === "true");
    refresh();
    return { ok: true, message: "Request updated." };
  });
}
