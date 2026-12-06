import { followAction, unfollowAction } from "@/app/actions/social";
import { ActionButton } from "./ui/action-button";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";

/** Reads the locale: render inside a Suspense boundary. */
export async function FollowButton({ kind, id, status, name }: { kind: "user" | "org" | "project"; id: string; status: "ACTIVE" | "PENDING" | null; name: string }) {
  const swap = `follow:${kind}:${id}`;
  const t = (await getI18n()).t.profiles.relationship;
  return status ? (
    <ActionButton action={unfollowAction} fields={{ kind, id }} swapFocus={swap} ariaLabel={fill(t.unfollowName, { name })}>
      {t.following}
    </ActionButton>
  ) : (
    <ActionButton action={followAction} fields={{ kind, id }} variant="primary" swapFocus={swap} ariaLabel={fill(t.followName, { name })}>
      {t.follow}
    </ActionButton>
  );
}
