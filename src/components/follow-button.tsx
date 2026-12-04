import { followAction, unfollowAction } from "@/app/actions/social";
import { ActionButton } from "./ui/action-button";

export function FollowButton({ kind, id, status, name }: { kind: "user" | "org" | "project"; id: string; status: "ACTIVE" | "PENDING" | null; name: string }) {
  const swap = `follow:${kind}:${id}`;
  return status ? (
    <ActionButton action={unfollowAction} fields={{ kind, id }} swapFocus={swap} ariaLabel={`Following ${name}, unfollow`}>
      Following
    </ActionButton>
  ) : (
    <ActionButton action={followAction} fields={{ kind, id }} variant="primary" swapFocus={swap} ariaLabel={`Follow ${name}`}>
      Follow
    </ActionButton>
  );
}
