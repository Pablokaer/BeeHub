import Link from "next/link";
import { MessageSquare, UserCheck, UserPlus } from "lucide-react";
import type { RelationshipState } from "@/server/social/graph";
import {
  blockAction, cancelConnectionAction, connectAction, followAction, removeConnectionAction, respondConnectionAction, startConversationAction, unfollowAction,
} from "@/app/actions/social";
import { ActionButton } from "./ui/action-button";
import { ButtonLink } from "./ui/button";
import { ReportButton } from "./report-dialog";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";

/** Connect / follow / message controls for someone else's profile. Reads the locale: render inside a Suspense boundary. */
export async function RelationshipActions({ userId, name, rel, canMessage, verified }: { userId: string; name: string; rel: RelationshipState; canMessage: boolean; verified: boolean }) {
  const t = (await getI18n()).t.profiles.relationship;
  if (rel.isSelf) {
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <ButtonLink href="/profile/edit">
          {t.editProfile} <span aria-hidden="true">▸</span>
        </ButtonLink>
        <Link href="/saved" className="link inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
          {t.savedItems}
        </Link>
      </div>
    );
  }
  // Connection controls replace one another after each step; focus follows to the new one.
  const swap = `connection:${userId}`;
  const connection = rel.connection === "ACCEPTED" ? "connected" : rel.connection === "PENDING" ? (rel.connectionRequestedByViewer ? "sent" : "received") : "none";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {connection === "none" &&
        (verified ? (
          <ActionButton action={connectAction} fields={{ userId }} variant="primary" swapFocus={swap} ariaLabel={fill(t.connectWith, { name })}>
            <UserPlus className="size-4" aria-hidden /> {t.connect}
          </ActionButton>
        ) : (
          <span className="text-xs text-muted">{t.verifyToConnect}</span>
        ))}
      {connection === "sent" && (
        <ActionButton action={cancelConnectionAction} fields={{ userId }} swapFocus={swap} confirm={t.withdrawConfirm}>
          {t.requestSent}
        </ActionButton>
      )}
      {connection === "received" && (
        <>
          <ActionButton action={respondConnectionAction} fields={{ userId, accept: "true" }} variant="primary" swapFocus={swap}>
            {t.acceptRequest}
          </ActionButton>
          <ActionButton action={respondConnectionAction} fields={{ userId, accept: "false" }} swapFocus={swap}>
            {t.decline}
          </ActionButton>
        </>
      )}
      {connection === "connected" && (
        <ActionButton action={removeConnectionAction} fields={{ userId }} swapFocus={swap} confirm={t.removeConfirm} title={t.removeConnection}>
          <UserCheck className="size-4" aria-hidden /> {t.connected}
        </ActionButton>
      )}
      {rel.follow ? (
        <ActionButton action={unfollowAction} fields={{ kind: "user", id: userId }} swapFocus={`follow:user:${userId}`}>
          {rel.follow === "PENDING" ? t.followRequested : t.following}
        </ActionButton>
      ) : (
        <ActionButton action={followAction} fields={{ kind: "user", id: userId }} swapFocus={`follow:user:${userId}`}>
          {t.follow}
        </ActionButton>
      )}
      {canMessage && (
        <ActionButton action={startConversationAction} fields={{ userId }}>
          <MessageSquare className="size-4" aria-hidden /> {t.message}
        </ActionButton>
      )}
      <span className="flex items-center gap-3 pl-1">
        <ActionButton action={blockAction} fields={{ userId }} variant="ghost" confirm={fill(t.blockConfirm, { name })} className="text-muted">
          {t.block}
        </ActionButton>
        <ReportButton targetType="USER" targetId={userId} />
      </span>
    </div>
  );
}
