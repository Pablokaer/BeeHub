"use server";

import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { runAction } from "@/server/action-utils";
import { requireViewer } from "@/server/auth/viewer";
import { changeStaffRole, parseSiteRole } from "@/server/staff";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

const ROLE_MESSAGES = {
  USER: "Staff role removed. Their sessions were signed out.",
  MODERATOR: "Moderator appointed. They must sign in again and use two-factor authentication.",
  ADMIN: "Admin appointed. They must sign in again and use two-factor authentication.",
} as const;

/** ADMIN-only (recent second factor): grants or withdraws MODERATOR/ADMIN by username, through `setSiteRole`. */
export async function changeStaffRoleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    const viewer = await requireViewer();
    const role = parseSiteRole(str(formData, "role"));
    await changeStaffRole(viewer, str(formData, "username").slice(0, 64), role);
    refresh();
    return { ok: true, message: ROLE_MESSAGES[role] };
  });
}
