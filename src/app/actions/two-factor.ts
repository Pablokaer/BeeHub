"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { safeRedirect } from "@/lib/safe-redirect";
import { passwordAndCodeSchema, twoFactorCodeSchema } from "@/lib/validation";
import { parseForm, runAction, setFlash } from "@/server/action-utils";
import {
  cancelTwoFactorEnrollment, confirmStepUp, confirmTwoFactorEnrollment, disableTwoFactor, regenerateRecoveryCodes, startTwoFactorEnrollment,
} from "@/server/auth/two-factor";
import { getRequestContext, getSessionToken, requireViewer } from "@/server/auth/viewer";
import { STAFF_REAUTH_MINUTES } from "@/server/auth/types";

export type RecoveryCodesData = { recoveryCodes: string[] };

export async function startTwoFactorAction(_prev: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await startTwoFactorEnrollment(viewer);
    refresh();
    return { ok: true };
  });
}

export async function cancelTwoFactorAction(_prev: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await cancelTwoFactorEnrollment(viewer);
    refresh();
    return { ok: true, message: "Setup cancelled." };
  });
}

/** Returns the recovery codes without refreshing, so the page keeps showing them until the user is done. */
export async function confirmTwoFactorAction(_prev: ActionState, formData: FormData): Promise<ActionState<RecoveryCodesData>> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(passwordAndCodeSchema, formData);
    const data = await confirmTwoFactorEnrollment(viewer, input.currentPassword, input.code, await getSessionToken(), await getRequestContext());
    return { ok: true, message: "Two-factor authentication is on.", data };
  });
}

export async function regenerateRecoveryCodesAction(_prev: ActionState, formData: FormData): Promise<ActionState<RecoveryCodesData>> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(twoFactorCodeSchema, formData);
    const data = await regenerateRecoveryCodes(viewer, input.code, await getRequestContext());
    return { ok: true, message: "New recovery codes created. The old ones no longer work.", data };
  });
}

export async function disableTwoFactorAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(passwordAndCodeSchema, formData);
    await disableTwoFactor(viewer, input.currentPassword, input.code, await getRequestContext());
    refresh();
    return { ok: true, message: "Two-factor authentication is off." };
  });
}

/** Staff step-up: a fresh code reopens the moderation tools for this session. */
export async function stepUpAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(twoFactorCodeSchema, formData);
    await confirmStepUp(viewer, input.code, await getSessionToken(), await getRequestContext());
    await setFlash(`Verified. Moderation tools are unlocked for ${STAFF_REAUTH_MINUTES} minutes.`);
    redirect(safeRedirect(formData.get("next"), "/moderation"));
  });
}
