"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { configurableNotificationTypes } from "@/lib/constants";
import { changeEmailSchema, changePasswordSchema, confirmPasswordSchema, educationSchema, experienceSchema, privacySchema, profileSchema } from "@/lib/validation";
import { parseForm, runAction, setFlash } from "@/server/action-utils";
import { acceptCurrentTerms, cancelEmailChange, changeEmail, changePassword, deactivateAccount, requestAccountDeletion, revokeOtherSessions, revokeSession } from "@/server/auth/service";
import { endSession, getRequestContext, getSessionId, requireViewer, startSession } from "@/server/auth/viewer";
import { deleteEducation, deleteExperience, updatePrivacy, updateProfile, upsertEducation, upsertExperience } from "@/server/profiles";
import { updateNotificationPreferences } from "@/server/notifications";
import { unblockUser } from "@/server/social/graph";
import { localizedAction } from "@/server/profiles-i18n";
import { profilesEn } from "@/lib/i18n/messages/profiles";

/** Toasts of the profile actions, in English; localizedAction translates them. */
const T = profilesEn.server.toasts;

export async function updateProfileAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(profileSchema, formData, ["skills", "interests", "availability", "preferredWorkModes", "preferredCollabs", "languages"]);
    await updateProfile(viewer, input);
    refresh();
    return { ok: true, message: T.profileSaved };
  });
}

export async function saveExperienceAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await upsertExperience(viewer, parseForm(experienceSchema, formData));
    refresh();
    return { ok: true, message: T.experienceSaved };
  });
}

export async function deleteExperienceAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await deleteExperience(viewer, String(formData.get("id")));
    refresh();
    return { ok: true, message: T.experienceRemoved };
  });
}

export async function saveEducationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await upsertEducation(viewer, parseForm(educationSchema, formData));
    refresh();
    return { ok: true, message: T.educationSaved };
  });
}

export async function deleteEducationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await deleteEducation(viewer, String(formData.get("id")));
    refresh();
    return { ok: true, message: T.educationRemoved };
  });
}

export async function updatePrivacyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await updatePrivacy(viewer, parseForm(privacySchema, formData));
    refresh();
    return { ok: true, message: "Privacy settings saved." };
  });
}

export async function updateNotificationPrefsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const types = configurableNotificationTypes;
    await updateNotificationPreferences(
      viewer,
      types.map((type) => ({ type, inApp: formData.get(`inApp:${type}`) === "on", email: formData.get(`email:${type}`) === "on" })),
    );
    refresh();
    return { ok: true, message: "Notification preferences saved." };
  });
}

export async function changePasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(changePasswordSchema, formData);
    await changePassword(viewer, input.currentPassword, input.password, await getSessionId());
    // The credential changed: this browser gets a new session too.
    await startSession(viewer.id);
    return { ok: true, message: "Password changed. Other sessions were signed out." };
  });
}

export async function changeEmailAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(changeEmailSchema, formData);
    await changeEmail(viewer, input.email, input.currentPassword, await getRequestContext());
    refresh();
    // The same message whether or not the address already has an account.
    return { ok: true, message: `Check ${input.email.trim()} for a confirmation link. Your email stays the same until you confirm.` };
  });
}

export async function cancelEmailChangeAction(_prev: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await cancelEmailChange(viewer);
    refresh();
    return { ok: true, message: "Email change cancelled." };
  });
}

export async function revokeSessionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await revokeSession(viewer, String(formData.get("id")));
    refresh();
    return { ok: true, message: "Session signed out." };
  });
}

export async function revokeOtherSessionsAction(_prev: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await revokeOtherSessions(viewer.id, await getSessionId());
    refresh();
    return { ok: true, message: "Signed out of all other sessions." };
  });
}

export async function unblockAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await unblockUser(viewer, String(formData.get("userId")));
    refresh();
    return { ok: true, message: "Unblocked." };
  });
}

export async function deactivateAccountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(confirmPasswordSchema, formData);
    await deactivateAccount(viewer, input.currentPassword);
    await endSession();
    await setFlash("Your account is deactivated. Sign in again any time to reactivate it.", "info");
    redirect("/");
  });
}

export async function deleteAccountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(confirmPasswordSchema, formData);
    if (formData.get("confirm") !== "DELETE") return { ok: false, message: "Type DELETE to confirm.", fieldErrors: { confirm: "Type DELETE to confirm" } };
    const { scheduledFor } = await requestAccountDeletion(viewer, input.currentPassword);
    await endSession();
    const when = scheduledFor.toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "UTC" });
    await setFlash(`Your account is deactivated and will be erased on ${when}. To keep it, sign in again before then or use the link we emailed you.`, "info");
    redirect("/");
  });
}

export async function acceptTermsAction(_prev: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await acceptCurrentTerms(viewer);
    refresh();
    return { ok: true, message: "Thanks. You're all set." };
  });
}
