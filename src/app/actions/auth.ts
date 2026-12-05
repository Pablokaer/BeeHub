"use server";

import { safeRedirect } from "@/lib/safe-redirect";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { forgotPasswordSchema, loginSchema, resetPasswordSchema, signupSchema } from "@/lib/validation";
import { parseForm, runAction, setFlash } from "@/server/action-utils";
import { authenticate, isNewAccount, requestPasswordReset, resendVerification, resetPassword, signup, verifyEmail } from "@/server/auth/service";
import { endSession, getRequestContext, getViewer, requireViewer, startSession } from "@/server/auth/viewer";

export async function signupAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const input = parseForm(signupSchema, formData);
    // The same answer whether or not the address was already registered (no account enumeration): a
    // new account gets a confirmation link, an existing holder an email saying someone tried to sign up.
    await signup(input, await getRequestContext());
    return { ok: true, message: `Check your inbox: we sent an email to ${input.email.trim().toLowerCase()} with the next step.` };
  });
}

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const input = parseForm(loginSchema, formData);
    const user = await authenticate(input.email, input.password, await getRequestContext());
    await startSession(user.id);
    redirect(safeRedirect(formData.get("next")));
  });
}

export async function logoutAction(): Promise<void> {
  await endSession();
  redirect("/");
}

export async function forgotPasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const input = parseForm(forgotPasswordSchema, formData);
    await requestPasswordReset(input.email, await getRequestContext());
    return { ok: true, message: "If an account exists for that email, a reset link is on its way." };
  });
}

export async function resetPasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const input = parseForm(resetPasswordSchema, formData);
    const user = await resetPassword(input.token, input.password, await getRequestContext());
    await startSession(user.id);
    await setFlash("Your password was updated. You're signed in.");
    redirect("/feed");
  });
}

export async function verifyEmailAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const token = String(formData.get("token") ?? "");
    const userId = await verifyEmail(token);
    if (!(await getViewer()) && (await isNewAccount(userId))) {
      // Just signed up (signup starts no session): sign in, then set up the profile.
      await setFlash("Email confirmed. Sign in to set up your profile.");
      redirect(`/login?next=${encodeURIComponent("/profile/edit?welcome=1")}`);
    }
    await setFlash("Email confirmed. You can now publish, apply and message.");
    redirect((await getViewer()) ? "/feed" : "/login");
  });
}

export async function resendVerificationAction(_prev: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    if (viewer.emailVerified) return { ok: true, message: "Your email is already verified." };
    await resendVerification(viewer);
    refresh();
    return { ok: true, message: `We sent a new confirmation link to ${viewer.email}.` };
  });
}
