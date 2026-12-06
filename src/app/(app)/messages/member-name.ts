import type { Messages } from "@/lib/i18n/messages/en";
import type { ConversationMember } from "@/server/messaging";

/** otherMemberName (src/server/messaging.ts) in the page's language. */
export function memberName(other: ConversationMember | null, t: Messages["profiles"]["messages"]): string {
  if (!other || other.status === "DELETED") return t.deletedMember;
  if (other.status !== "ACTIVE") return t.unavailableMember;
  return other.profile?.displayName ?? other.username;
}
