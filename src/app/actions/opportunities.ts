"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { OpportunityStatus, ApplicationStatus } from "@/generated/prisma/enums";
import { z } from "zod";
import type { ActionState } from "@/lib/action-state";
import { applicationSchema, opportunitySchema } from "@/lib/validation";
import { parse, parseForm, runAction, setFlash } from "@/server/action-utils";
import { requireVerifiedViewer, requireViewer } from "@/server/auth/viewer";
import { createOpportunity, setOpportunityStatus, updateOpportunity } from "@/server/opportunities";
import { applyToOpportunity, updateApplicationStatus, withdrawApplication } from "@/server/applications";
import { getI18n } from "@/server/i18n";
import { localized } from "@/server/i18n-projects";

/** The catalog strings of this area, in the request's language. */
const text = async () => (await getI18n()).t.projects.toasts;

export async function createOpportunityAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireVerifiedViewer();
    const input = parseForm(opportunitySchema, formData, ["skills", "topics"]);
    const opp = await createOpportunity(viewer, input, { announce: formData.get("announce") === "on" });
    const t = await text();
    await setFlash(input.publish ? t.opportunityPublished : t.draftSaved);
    redirect(`/opportunities/${opp.id}`);
  }));
}

export async function updateOpportunityAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const id = String(formData.get("opportunityId"));
    const input = parseForm(opportunitySchema, formData, ["skills", "topics"]);
    await updateOpportunity(viewer, id, input);
    await setFlash((await text()).opportunitySaved);
    redirect(`/opportunities/${id}`);
  }));
}

export async function setOpportunityStatusAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const status = parse(z.enum(OpportunityStatus), String(formData.get("status")));
    await setOpportunityStatus(viewer, String(formData.get("opportunityId")), status);
    refresh();
    const t = await text();
    const msg: Partial<Record<OpportunityStatus, string>> = {
      OPEN: t.opportunityOpen,
      CLOSED: t.opportunityClosed,
      FILLED: t.opportunityFilled,
      ARCHIVED: t.opportunityArchived,
    };
    return { ok: true, message: msg[status] ?? t.updated };
  }));
}

export async function applyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireVerifiedViewer();
    await applyToOpportunity(viewer, parseForm(applicationSchema, formData));
    refresh();
    return { ok: true, message: (await text()).applicationSent };
  }));
}

export async function withdrawApplicationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    await withdrawApplication(viewer, String(formData.get("applicationId")));
    refresh();
    return { ok: true, message: (await text()).applicationWithdrawn };
  }));
}

export async function updateApplicationStatusAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const status = parse(z.enum(ApplicationStatus), String(formData.get("status")));
    await updateApplicationStatus(viewer, String(formData.get("applicationId")), status, {
      note: String(formData.get("note") ?? "").trim().slice(0, 500) || undefined,
      markFilled: formData.get("markFilled") === "on",
      addToTeam: formData.get("addToTeam") !== "off",
    });
    refresh();
    return { ok: true, message: (await text()).applicationUpdated };
  }));
}
