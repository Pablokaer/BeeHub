"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/server/action-utils";
import { ValidationError } from "@/server/errors";
import { unsubscribeWithToken } from "@/server/mail/unsubscribe";

/**
 * The button on /unsubscribe. Public on purpose (no session): the signed token from the email is the
 * authorization, and it can only turn email off (src/server/mail/unsubscribe.ts). Idempotent.
 */
export async function unsubscribeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const result = await unsubscribeWithToken(String(formData.get("token") ?? ""));
    if (!result.ok) throw new ValidationError("This unsubscribe link is invalid or has expired. Sign in to change your email settings.");
    redirect(`/unsubscribe?done=${result.scope}`);
  });
}
