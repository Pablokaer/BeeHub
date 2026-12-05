import "server-only";
import type { RequestContext } from "../auth/types";

/**
 * Bot protection for public forms that anyone can submit without an account (today: /contact).
 *
 * HOOK: the real challenge (PR #155) is not merged yet. Until it is, this only applies the honeypot:
 * a hidden field real visitors never fill. When #155 lands, verify its token here (it arrives in the
 * same FormData, and `ctx` carries the client address); every caller already awaits this function and
 * refuses the submission when it returns false, so nothing else needs to change. The rate limits in
 * src/server/support.ts stay in place either way.
 */

/** Name of the hidden field. Something a form-filling bot is tempted to fill, that people never see. */
export const HONEYPOT_FIELD = "website";

export type BotCheckResult = { ok: true } | { ok: false; reason: "honeypot" | "challenge" };

export async function checkBot(formData: FormData, _ctx: RequestContext = {}): Promise<BotCheckResult> {
  const trap = formData.get(HONEYPOT_FIELD);
  if (typeof trap === "string" && trap.trim() !== "") return { ok: false, reason: "honeypot" };
  // #155: verify the challenge token here and return { ok: false, reason: "challenge" } when it fails.
  return { ok: true };
}
