"use server";

import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { accountRecoverySchema } from "@/lib/validation";
import { parseForm, runAction } from "@/server/action-utils";
import { recoverAccount, type RecoveryResult } from "@/server/auth/recovery";
import { confirmStepUp } from "@/server/auth/two-factor";
import { getRequestContext, getSessionToken, requireViewer } from "@/server/auth/viewer";
import { ForbiddenError } from "@/server/errors";

/**
 * Staff-assisted account recovery (docs/ops/account-recovery.md). ADMIN only. The form carries a fresh
 * code from the administrator's authenticator: it is checked (and audited as a step-up) before anything
 * else, so every recovery is preceded by its own second-factor confirmation.
 */
export async function recoverAccountAction(_prev: ActionState, formData: FormData): Promise<ActionState<RecoveryResult>> {
  return runAction(async () => {
    const viewer = await requireViewer();
    // Before the code: a non-admin must not be able to use this form to burn or probe codes.
    if (viewer.role !== "ADMIN") throw new ForbiddenError();
    const input = parseForm(accountRecoverySchema, formData);
    const ctx = await getRequestContext();
    await confirmStepUp(viewer, input.code, await getSessionToken(), ctx);
    const result = await recoverAccount(
      { ...viewer, twoFactorVerifiedAt: new Date() },
      { userId: input.userId, reason: input.reason, resetTwoFactor: input.resetTwoFactor, newEmail: input.newEmail, confirmUsername: input.confirmUsername },
      ctx,
    );
    refresh();
    const done = [result.twoFactorReset && "two-factor turned off", result.emailReplaced && "email address replaced"].filter(Boolean).join(", ");
    return {
      ok: true,
      message: `Account recovered (${done || "sign-in reset"}). ${result.sessionsRevoked} session(s) signed out; the member was emailed a link to set a new password.`,
      data: result,
    };
  });
}
