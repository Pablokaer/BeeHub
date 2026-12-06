"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { inviteSchema, memberRoleSchema, organizationSchema, partnershipRequestSchema, projectSchema } from "@/lib/validation";
import { parse, parseForm, runAction, setFlash } from "@/server/action-utils";
import { requireVerifiedViewer, requireViewer } from "@/server/auth/viewer";
import { createOrganization, removeOrgMember, setOrganizationArchived, transferOrgOwnership, updateOrgMemberRole, updateOrganization } from "@/server/organizations";
import {
  addProjectImage, createProject, removeProjectImage, removeProjectMember, setProjectArchived, transferProjectOwnership, updateProject, updateProjectMember,
} from "@/server/projects";
import { cancelInvitation, inviteToOrganization, inviteToProject, respondToInvitation } from "@/server/invitations";
import { cancelPartnershipRequest, endPartnership, requestPartnership, respondToPartnership } from "@/server/partnerships";
import { ValidationError } from "@/server/errors";
import { required } from "@/lib/invariant";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";
import { localized } from "@/server/i18n-projects";

/** The catalog strings of this area, in the request's language. */
const text = async () => (await getI18n()).t.projects.toasts;

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

// ───────────── Organizations ─────────────

export async function createOrganizationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireVerifiedViewer();
    const org = await createOrganization(viewer, parseForm(organizationSchema, formData, ["tags"]));
    await setFlash(fill((await text()).orgCreated, { name: org.name }));
    redirect(`/orgs/${org.slug}/manage/members`);
  }));
}

export async function updateOrganizationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(organizationSchema, formData, ["tags"]);
    await updateOrganization(viewer, str(formData, "organizationId"), input);
    await setFlash((await text()).orgSaved);
    redirect(`/orgs/${input.slug}/manage`);
  }));
}

export async function updateOrgMemberAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    await updateOrgMemberRole(viewer, str(formData, "organizationId"), str(formData, "userId"), parse(memberRoleSchema, str(formData, "role")));
    refresh();
    return { ok: true, message: (await text()).roleUpdated };
  }));
}

export async function removeOrgMemberAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const userId = str(formData, "userId");
    await removeOrgMember(viewer, str(formData, "organizationId"), userId);
    if (userId === viewer.id) {
      await setFlash((await text()).leftOrg);
      redirect("/my-projects");
    }
    refresh();
    return { ok: true, message: (await text()).memberRemoved };
  }));
}

export async function transferOrgAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    await transferOrgOwnership(viewer, str(formData, "organizationId"), str(formData, "userId"));
    refresh();
    return { ok: true, message: (await text()).ownershipTransferred };
  }));
}

export async function archiveOrgAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const archived = str(formData, "archived") === "true";
    await setOrganizationArchived(viewer, str(formData, "organizationId"), archived);
    refresh();
    const t = await text();
    return { ok: true, message: archived ? t.orgArchived : t.orgRestored };
  }));
}

export async function inviteToOrgAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireVerifiedViewer();
    await inviteToOrganization(viewer, str(formData, "organizationId"), parseForm(inviteSchema, formData));
    refresh();
    return { ok: true, message: (await text()).invitationSent };
  }));
}

// ───────────── Projects ─────────────

export async function createProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireVerifiedViewer();
    const project = await createProject(viewer, parseForm(projectSchema, formData, ["tech", "topics"]));
    await setFlash(fill((await text()).projectCreated, { name: project.name }));
    redirect(`/p/${project.slug}`);
  }));
}

export async function updateProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const input = parseForm(projectSchema, formData, ["tech", "topics"]);
    await updateProject(viewer, str(formData, "projectId"), input);
    await setFlash((await text()).projectSaved);
    redirect(`/projects/${input.slug}/manage`);
  }));
}

export async function addProjectImageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const key = str(formData, "key");
    if (!key) throw new ValidationError("Upload an image first.", { key: "Upload an image first" });
    await addProjectImage(viewer, str(formData, "projectId"), key, str(formData, "caption").slice(0, 200) || undefined);
    refresh();
    return { ok: true, message: (await text()).imageAdded };
  }));
}

export async function removeProjectImageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    await removeProjectImage(viewer, str(formData, "projectId"), str(formData, "imageId"));
    refresh();
    return { ok: true, message: (await text()).imageRemoved };
  }));
}

export async function updateProjectMemberAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const role = formData.get("role") ? parse(memberRoleSchema, str(formData, "role")) : undefined;
    const title = formData.has("title") ? str(formData, "title").trim().slice(0, 80) || null : undefined;
    await updateProjectMember(viewer, str(formData, "projectId"), str(formData, "userId"), { role, title });
    refresh();
    return { ok: true, message: (await text()).memberUpdated };
  }));
}

export async function removeProjectMemberAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const userId = str(formData, "userId");
    await removeProjectMember(viewer, str(formData, "projectId"), userId);
    if (userId === viewer.id) {
      await setFlash((await text()).leftProject);
      redirect("/my-projects");
    }
    refresh();
    return { ok: true, message: (await text()).memberRemoved };
  }));
}

export async function transferProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    await transferProjectOwnership(viewer, str(formData, "projectId"), str(formData, "userId"));
    refresh();
    return { ok: true, message: (await text()).ownershipTransferred };
  }));
}

export async function archiveProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const archived = str(formData, "archived") === "true";
    await setProjectArchived(viewer, str(formData, "projectId"), archived);
    refresh();
    const t = await text();
    return { ok: true, message: archived ? t.projectArchived : t.projectRestored };
  }));
}

export async function inviteToProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireVerifiedViewer();
    await inviteToProject(viewer, str(formData, "projectId"), parseForm(inviteSchema, formData));
    refresh();
    return { ok: true, message: (await text()).invitationSent };
  }));
}

// ───────────── Invitations ─────────────

export async function respondInvitationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const accept = str(formData, "accept") === "true";
    const inv = await respondToInvitation(viewer, str(formData, "invitationId"), accept);
    if (accept) {
      await setFlash(fill((await text()).welcome, { name: inv.project?.name ?? inv.organization?.name ?? "" }));
      redirect(inv.project ? `/p/${inv.project.slug}` : `/o/${required(inv.organization, "Invitation has neither a project nor an organization").slug}`);
    }
    refresh();
    return { ok: true, message: (await text()).invitationDeclined };
  }));
}

export async function cancelInvitationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    await cancelInvitation(viewer, str(formData, "invitationId"));
    refresh();
    return { ok: true, message: (await text()).invitationCanceled };
  }));
}

// ───────────── Partnerships ─────────────

function entityRef(kind: string | undefined, id: string | undefined) {
  if (!id) throw new ValidationError("Choose a project or organization.");
  if (kind === "project" || kind === "p") return { projectId: id };
  if (kind === "org" || kind === "o") return { organizationId: id };
  throw new ValidationError("Choose a project or organization.");
}

export async function requestPartnershipAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireVerifiedViewer();
    const input = parseForm(partnershipRequestSchema, formData);
    if (input.from === "user") throw new ValidationError(undefined, { from: "Choose one of your projects or organizations" });
    const [kind, id] = input.from.split(":");
    const result = await requestPartnership(viewer, entityRef(kind, id), entityRef(input.targetType, input.targetId), input.message);
    refresh();
    const t = await text();
    return { ok: true, message: result.accepted ? t.partnersNow : t.partnershipRequested };
  }));
}

export async function respondPartnershipAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    const accept = str(formData, "accept") === "true";
    await respondToPartnership(viewer, str(formData, "partnershipId"), accept);
    refresh();
    const t = await text();
    return { ok: true, message: accept ? t.partnershipAccepted : t.requestDeclined };
  }));
}

export async function cancelPartnershipAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    await cancelPartnershipRequest(viewer, str(formData, "partnershipId"));
    refresh();
    return { ok: true, message: (await text()).requestCanceled };
  }));
}

export async function endPartnershipAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localized(runAction(async () => {
    const viewer = await requireViewer();
    await endPartnership(viewer, str(formData, "partnershipId"));
    refresh();
    return { ok: true, message: (await text()).partnershipEnded };
  }));
}
