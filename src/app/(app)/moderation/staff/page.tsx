import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/server/auth/viewer";
import { listStaff } from "@/server/staff";
import { timeAgo } from "@/lib/format";
import { changeStaffRoleAction } from "@/app/actions/staff";
import { ActionButton } from "@/components/ui/action-button";
import { ActionForm, Field, Input, Select, SubmitButton } from "@/components/ui/form";
import { Badge, PageHeader, Panel } from "@/components/ui/misc";

export const metadata: Metadata = { title: "Staff" };

/**
 * ADMIN-only staff management: who holds MODERATOR or ADMIN, and grant or withdraw those roles.
 * Every change goes through `setSiteRole` (audited, signs the member out everywhere). Moderators get
 * the same 404 as members.
 */
export default async function StaffPage() {
  // Staff only, with two-factor on and a recent code (SEC-09); then admins only.
  const viewer = await requireStaffPage("/moderation/staff");
  if (viewer.role !== "ADMIN") notFound();
  const staff = await listStaff(viewer);
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow={<Link href="/moderation" className="hover:underline">Moderation</Link>}
        title="Staff"
        description="Moderators and admins. Every change is recorded in the audit log and signs the member out, so the new role applies from their next sign-in (with two-factor authentication)."
      />
      <Panel aria-labelledby="staff-grant" className="mb-4 p-4">
        <h2 id="staff-grant" className="text-sm font-semibold">Appoint or change a role</h2>
        <ActionForm action={changeStaffRoleAction} resetOnSuccess className="mt-3 flex flex-wrap items-end gap-3">
          <Field label="Username" name="username" hint="An active member with a verified email." className="min-w-56 flex-1">
            <Input name="username" required maxLength={64} autoComplete="off" placeholder="@username" />
          </Field>
          <Field label="Role" name="role">
            <Select name="role" defaultValue="MODERATOR">
              <option value="MODERATOR">Moderator</option>
              <option value="ADMIN">Admin</option>
              <option value="USER">Member (no staff role)</option>
            </Select>
          </Field>
          <SubmitButton pendingLabel="Saving…">Save role</SubmitButton>
        </ActionForm>
      </Panel>
      <Panel className="overflow-x-auto p-0" aria-labelledby="staff-list">
        <h2 id="staff-list" className="px-4 pt-3 text-sm font-semibold">Current staff</h2>
        <table className="w-full text-[13px]">
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" className="px-4 py-2 font-semibold">Member</th>
              <th scope="col" className="px-4 py-2 font-semibold">Role</th>
              <th scope="col" className="px-4 py-2 font-semibold">Two-factor</th>
              <th scope="col" className="px-4 py-2 font-semibold">Last sign-in</th>
              <th scope="col" className="px-4 py-2 font-semibold"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {staff.map((s) => (
              <tr key={s.id}>
                <td className="px-4 py-2">
                  <Link href={`/u/${s.username}`} className="font-medium hover:underline">{s.profile?.displayName ?? s.username}</Link>
                  <span className="block text-xs text-muted">@{s.username}{s.status !== "ACTIVE" ? ` · ${s.status.toLowerCase()}` : ""}</span>
                </td>
                <td className="px-4 py-2"><Badge tone={s.role === "ADMIN" ? "accent" : "neutral"}>{s.role === "ADMIN" ? "Admin" : "Moderator"}</Badge></td>
                <td className="px-4 py-2 text-muted">{s.twoFactor?.enabledAt ? "on" : "not set up"}</td>
                <td className="whitespace-nowrap px-4 py-2 text-muted">{s.lastLoginAt ? timeAgo(s.lastLoginAt) : "never"}</td>
                <td className="px-4 py-2">
                  {s.id === viewer.id ? (
                    <span className="text-xs text-muted">you</span>
                  ) : (
                    <div className="flex flex-wrap justify-end gap-2">
                      {s.role === "ADMIN" ? (
                        <ActionButton action={changeStaffRoleAction} fields={{ username: s.username, role: "MODERATOR" }} confirm={`Make @${s.username} a moderator instead of an admin?`}>
                          Make moderator
                        </ActionButton>
                      ) : (
                        <ActionButton action={changeStaffRoleAction} fields={{ username: s.username, role: "ADMIN" }} confirm={`Make @${s.username} an admin? Admins can appoint and remove staff.`}>
                          Make admin
                        </ActionButton>
                      )}
                      <ActionButton action={changeStaffRoleAction} fields={{ username: s.username, role: "USER" }} variant="danger" confirm={`Remove @${s.username}'s staff role?`}>
                        Remove
                      </ActionButton>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}
