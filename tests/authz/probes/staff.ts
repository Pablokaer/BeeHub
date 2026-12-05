/** §16 Moderation: the ADMIN-only Staff page and role changes (MOD-13, MOD-14). */
import StaffPage from "@/app/(app)/moderation/staff/page";
import { changeStaffRoleAction } from "@/app/actions/staff";
import { changeStaffRole, listStaff } from "@/server/staff";
import { act, pageOutcome } from "../harness";
import { mkUser, who } from "../world";
import { same, type ProbeTable } from "./types";

const staffOrMember = (k: string) => who({}, k === "ADM" ? "ADMIN" : k);

export const staffProbes: ProbeTable = {
  "MOD-13": {
    gate: { page: () => StaffPage() },
    // The page and the service agree: a 404 page for moderators and members (the service says FORBIDDEN).
    run: async (k) => {
      const a = await staffOrMember(k);
      const page = await pageOutcome(a, () => StaffPage());
      const service = await act(() => listStaff(a));
      return page === "A" && service === "A" ? "A" : page;
    },
  },
  "MOD-14": {
    gate: { action: changeStaffRoleAction, fields: { username: "nobody", role: "MODERATOR" } },
    run: async (k) => {
      const a = await staffOrMember(k);
      const [grant, revoke] = await Promise.all([mkUser(), mkUser({ role: "MODERATOR" })]);
      return same([await act(() => changeStaffRole(a, grant.username, "MODERATOR")), await act(() => changeStaffRole(a, revoke.username, "USER"))]);
    },
  },
};
