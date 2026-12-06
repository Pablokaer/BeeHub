"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { appealSchema, commentSchema, messageSchema, postSchema, reportSchema, suspensionAppealSchema } from "@/lib/validation";
import { parseForm, runAction, setFlash } from "@/server/action-utils";
import { getRequestContext, requireVerifiedViewer, requireViewer } from "@/server/auth/viewer";
import {
  blockUser, cancelConnectionRequest, follow, removeConnection, respondToConnectionRequest, respondToFollowRequest,
  sendConnectionRequest, unfollow, type FollowTarget,
} from "@/server/social/graph";
import { addComment, createPost, deleteComment, deletePost, toggleLike, toggleSave } from "@/server/posts";
import { blockConversationMember, sendMessage, startConversation } from "@/server/messaging";
import { markAllNotificationsRead, markNotificationRead } from "@/server/notifications";
import { fileReport, listAuditLogNetwork, resolveReport, setUserSuspended, type ModerationAction } from "@/server/moderation";
import { fileAppeal, fileSuspensionAppeal, resolveAppeal, type AppealDecision } from "@/server/appeals";
import { ValidationError } from "@/server/errors";
import { getI18n } from "@/server/i18n";
import { localizeState } from "@/server/localize-action";
import { feedEn } from "@/lib/i18n/messages/feed";
import type { Messages } from "@/lib/i18n/messages/en";
import { localizedAction } from "@/server/profiles-i18n";
import { profilesEn } from "@/lib/i18n/messages/profiles";

/** Post, comment and notification results are worded in feedEn.server and shown in the request's language. */
const say = feedEn.server;
const feedServer = (m: Messages) => m.feed.server;
/** Toasts of the network and message actions, in English; localizedAction translates them. */
const T = profilesEn.server.toasts;

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

function followTarget(fd: FormData): FollowTarget {
  const kind = str(fd, "kind");
  const id = str(fd, "id");
  if (kind === "user") return { userId: id };
  if (kind === "org") return { organizationId: id };
  if (kind === "project") return { projectId: id };
  throw new ValidationError(profilesEn.server.errors.unknownTarget);
}

// ───────────── Graph ─────────────

export async function connectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireVerifiedViewer();
    const r = await sendConnectionRequest(viewer, str(formData, "userId"), str(formData, "message").trim().slice(0, 300) || undefined);
    refresh();
    return { ok: true, message: r.status === "accepted" ? T.nowConnected : T.requestSent };
  });
}

export async function respondConnectionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    const accept = str(formData, "accept") === "true";
    await respondToConnectionRequest(viewer, str(formData, "userId"), accept);
    refresh();
    return { ok: true, message: accept ? T.connected : T.requestDeclined };
  });
}

export async function cancelConnectionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await cancelConnectionRequest(viewer, str(formData, "userId"));
    refresh();
    return { ok: true, message: T.requestCanceled };
  });
}

export async function removeConnectionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await removeConnection(viewer, str(formData, "userId"));
    refresh();
    return { ok: true, message: T.connectionRemoved };
  });
}

export async function followAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    const status = await follow(viewer, followTarget(formData));
    refresh();
    return { ok: true, message: status === "PENDING" ? T.followRequestSent : T.following };
  });
}

export async function unfollowAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await unfollow(viewer, followTarget(formData));
    refresh();
    return { ok: true, message: T.unfollowed };
  });
}

export async function respondFollowAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    const accept = str(formData, "accept") === "true";
    await respondToFollowRequest(viewer, str(formData, "userId"), accept);
    refresh();
    return { ok: true, message: accept ? T.followApproved : T.followDeclined };
  });
}

export async function blockAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await blockUser(viewer, str(formData, "userId"));
    await setFlash((await getI18n()).t.profiles.server.toasts.blocked, "info");
    redirect("/settings/blocked");
  });
}

/**
 * Block from inside a conversation: the server resolves the other participant from the conversation,
 * then the thread re-renders closed (main's block rules) instead of leaving for /settings/blocked.
 */
export async function blockInConversationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireViewer();
    await blockConversationMember(viewer, str(formData, "conversationId"));
    refresh();
    return { ok: true, message: T.blockedInConversation };
  });
}

// ───────────── Posts ─────────────

export async function createPostAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const viewer = await requireVerifiedViewer();
    const input = parseForm(postSchema, formData, ["imageKeys"]);
    await createPost(viewer, input);
    refresh();
    return { ok: true, message: input.repostOfId && !input.body ? say.sharedToFeed : say.posted };
  });
  return localizeState(state, feedServer);
}

export async function deletePostAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const viewer = await requireViewer();
    await deletePost(viewer, str(formData, "postId"));
    if (formData.get("redirect")) {
      await setFlash((await getI18n()).t.feed.server.postDeleted);
      redirect("/feed");
    }
    refresh();
    return { ok: true, message: say.postDeleted };
  });
  return localizeState(state, feedServer);
}

export async function toggleLikeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const viewer = await requireViewer();
    const r = await toggleLike(viewer, str(formData, "postId"));
    refresh();
    return { ok: true, data: r };
  });
  return localizeState(state, feedServer);
}

export async function toggleSaveAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const viewer = await requireViewer();
    const r = await toggleSave(viewer, str(formData, "postId"));
    refresh();
    return { ok: true, message: r.saved ? say.savedForLater : say.removedFromSaved, data: r };
  });
  return localizeState(state, feedServer);
}

export async function commentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const viewer = await requireVerifiedViewer();
    await addComment(viewer, parseForm(commentSchema, formData));
    refresh();
    return { ok: true };
  });
  return localizeState(state, feedServer);
}

export async function deleteCommentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const viewer = await requireViewer();
    await deleteComment(viewer, str(formData, "commentId"));
    refresh();
    return { ok: true, message: say.commentDeleted };
  });
  return localizeState(state, feedServer);
}

// ───────────── Messages ─────────────

export async function startConversationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireVerifiedViewer();
    const id = await startConversation(viewer, str(formData, "userId"));
    redirect(`/messages/${id}`);
  });
}

export async function sendMessageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return localizedAction(async () => {
    const viewer = await requireVerifiedViewer();
    const input = parseForm(messageSchema, formData);
    await sendMessage(viewer, str(formData, "conversationId"), input.body);
    refresh();
    return { ok: true };
  });
}

// ───────────── Notifications ─────────────

export async function markNotificationReadAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    const viewer = await requireViewer();
    // The destination is read from the viewer's own notification row, not the form.
    const href = await markNotificationRead(viewer, str(formData, "id"));
    if (href) redirect(href);
    refresh();
    return { ok: true };
  });
  return localizeState(state, feedServer);
}

export async function markAllNotificationsReadAction(_prev: ActionState): Promise<ActionState> {
  const state = await runAction(async () => {
    const viewer = await requireViewer();
    await markAllNotificationsRead(viewer);
    refresh();
    return { ok: true, message: say.allCaughtUp };
  });
  return localizeState(state, feedServer);
}

// ───────────── Reports & moderation ─────────────

export async function reportAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await fileReport(viewer, parseForm(reportSchema, formData));
    return { ok: true, message: "Thanks. Our moderators will review this report." };
  });
}

export async function resolveReportAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const action = str(formData, "action") as ModerationAction;
    if (!["dismiss", "remove_content", "suspend_user", "restore"].includes(action)) throw new ValidationError("Unknown action.");
    await resolveReport(viewer, str(formData, "reportId"), action, str(formData, "note").slice(0, 500) || undefined);
    refresh();
    return { ok: true, message: "Report resolved." };
  });
}

export async function suspendUserAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await setUserSuspended(viewer, str(formData, "userId"), str(formData, "suspended") === "true");
    refresh();
    return { ok: true, message: "Account status updated." };
  });
}

export type AuditNetworkRow = Awaited<ReturnType<typeof listAuditLogNetwork>>[number];

/** ADMIN-only: reveals IP addresses and user agents of recent audit entries. The access itself is audited. */
export async function revealAuditNetworkAction(_prev: ActionState<AuditNetworkRow[]>, _formData: FormData): Promise<ActionState<AuditNetworkRow[]>> {
  return runAction(async () => {
    const viewer = await requireViewer();
    return { ok: true, data: await listAuditLogNetwork(viewer, 150, await getRequestContext()) };
  });
}

// ───────────── Appeals ─────────────

export async function appealAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    await fileAppeal(viewer, parseForm(appealSchema, formData));
    await setFlash("Your appeal was sent. Another moderator will review it.");
    redirect("/notifications");
  });
}

/** Suspended members can't sign in, so the emailed token stands in for the session. */
export async function suspensionAppealAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const input = parseForm(suspensionAppealSchema, formData);
    await fileSuspensionAppeal(input.token, input.message);
    redirect("/appeal?sent=1");
  });
}

export async function resolveAppealAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const decision = str(formData, "decision") as AppealDecision;
    if (decision !== "uphold" && decision !== "overturn") throw new ValidationError("Unknown decision.");
    await resolveAppeal(viewer, str(formData, "appealId"), decision, str(formData, "note").slice(0, 500) || undefined);
    refresh();
    return { ok: true, message: decision === "overturn" ? "Appeal accepted and decision reversed." : "Appeal reviewed; the decision stands." };
  });
}
