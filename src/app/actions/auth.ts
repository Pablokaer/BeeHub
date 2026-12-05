"use server";

import { safeRedirect } from "@/lib/safe-redirect";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { CHALLENGE_FIELD } from "@/lib/challenge";
import { forgotPasswordSchema, loginSchema, resetPasswordSchema, signupSchema, twoFactorCodeSchema } from "@/lib/validation";
import { parseForm, runAction, setFlash } from "@/server/action-utils";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { authenticate, cancelAccountDeletion, confirmEmailChange, isNewAccount, requestPasswordReset, resendVerification, resetPassword, revertEmailChange, signup, verifyEmail } from "@/server/auth/service";
import { completeLoginChallenge, issueLoginChallenge } from "@/server/auth/two-factor";
import { ValidationError } from "@/server/errors";
import {
  clearLoginChallengeCookie, endSession, getLoginChallengeToken, getRequestContext, getSessionToken, getViewer, requireViewer, setLoginChallengeCookie, startSession,
} from "@/server/auth/viewer";

/** Request context plus the bot-challenge token the form submitted (if any). */
async function contextWithChallenge(formData: FormData) {
  const token = formData.get(CHALLENGE_FIELD);
  return { ...(await getRequestContext()), challengeToken: typeof token === "string" ? token : null };
}

export async function signupAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const input = parseForm(signupSchema, formData);
    // The same answer whether or not the address was already registered (no account enumeration): a
    // new account gets a confirmation link, an existing holder an email saying someone tried to sign up.
    await signup(input, await contextWithChallenge(formData));
    const { t } = await getI18n();
    return { ok: true, message: fill(t.auth.signup.sent, { email: input.email.trim().toLowerCase() }) };
  });
}

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const input = parseForm(loginSchema, formData);
    const { user, twoFactorChallenge } = await authenticate(input.email, input.password, await contextWithChallenge(formData));
    const next = safeRedirect(formData.get("next"));
    if (twoFactorChallenge) {
      await setLoginChallengeCookie(twoFactorChallenge.token, twoFactorChallenge.expiresAt);
      redirect(`/login/two-factor?next=${encodeURIComponent(next)}`);
    }
    await startSession(user.id);
    redirect(next);
  });
}

/** Second sign-in step: the code completes the challenge the password opened, then the session starts. */
export async function twoFactorLoginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const token = await getLoginChallengeToken();
    if (!token) throw new ValidationError("Your sign-in attempt expired. Sign in again.");
    const input = parseForm(twoFactorCodeSchema, formData);
    const { userId } = await completeLoginChallenge(token, input.code, await getRequestContext());
    await clearLoginChallengeCookie();
    await startSession(userId, { twoFactorVerified: true });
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
    await requestPasswordReset(input.email, await contextWithChallenge(formData));
    return { ok: true, message: (await getI18n()).t.auth.forgot.sent };
  });
}

export async function resetPasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const input = parseForm(resetPasswordSchema, formData);
    const user = await resetPassword(input.token, input.password, await getRequestContext());
    // An emailed link proves the address, not the second factor: finish signing in with a code.
    if (user.twoFactor?.enabledAt) {
      const challenge = await issueLoginChallenge(user.id);
      await setLoginChallengeCookie(challenge.token, challenge.expiresAt);
      await setFlash("Your password was updated. Enter your authentication code to finish signing in.");
      redirect("/login/two-factor");
    }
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

export async function restoreAccountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const token = String(formData.get("token") ?? "");
    await cancelAccountDeletion(token, await getRequestContext());
    await setFlash("Your account is restored and won't be deleted. Sign in to carry on.");
    redirect("/login");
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

export async function confirmEmailChangeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const token = String(formData.get("token") ?? "");
    await confirmEmailChange(token, await getSessionToken(), await getRequestContext());
    await setFlash("Email changed. Other sessions were signed out.");
    redirect((await getViewer()) ? "/settings" : "/login");
  });
}

export async function revertEmailChangeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const token = String(formData.get("token") ?? "");
    const email = await revertEmailChange(token, await getRequestContext());
    // Every session was revoked: drop this browser's stale cookie too.
    await endSession();
    await setFlash(`Your account is secured. We sent a link to ${email} to set a new password.`);
    redirect("/login");
  });
}
