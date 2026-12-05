"use client";

import { useActionState } from "react";
import { Loader2 } from "lucide-react";
import type { ActionState } from "@/lib/action-state";
import type { AuditNetworkRow } from "@/app/actions/social";
import { timeAgo } from "@/lib/format";
import { buttonClass } from "@/components/ui/button";

type Action = (prev: ActionState<AuditNetworkRow[]>, formData: FormData) => Promise<ActionState<AuditNetworkRow[]>>;

/** ADMIN-only: loads IP addresses and user agents on demand. Each reveal is recorded in the audit log. */
export function AuditNetwork({ action, ipRetentionDays }: { action: Action; ipRetentionDays: number }) {
  const [state, formAction, pending] = useActionState(action, null);
  const rows = state?.ok ? state.data : undefined;
  return (
    <div className="mt-4">
      <form action={formAction} className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={buttonClass("secondary", "sm")}>
          {pending && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
          {rows ? "Reload IP addresses" : "Show IP addresses"}
        </button>
        <p className="text-xs text-muted">Admins only. Viewing IP addresses and user agents is itself recorded in the audit log. IP addresses are cleared after {ipRetentionDays} days.</p>
      </form>
      {state && !state.ok && <p role="alert" className="mt-2 text-xs text-danger">{state.message}</p>}
      {rows && (
        <div className="panel mt-3 overflow-x-auto p-0">
          <table className="w-full text-[13px]">
            <caption className="sr-only">Audit log with IP addresses</caption>
            <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="px-4 py-2 font-semibold">When</th>
                <th scope="col" className="px-4 py-2 font-semibold">Actor</th>
                <th scope="col" className="px-4 py-2 font-semibold">Action</th>
                <th scope="col" className="px-4 py-2 font-semibold">IP</th>
                <th scope="col" className="px-4 py-2 font-semibold">User agent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap px-4 py-2 text-muted">{timeAgo(r.createdAt)}</td>
                  <td className="px-4 py-2">{r.actor ? `@${r.actor.username}` : "system"}</td>
                  <td className="px-4 py-2 font-mono text-xs">{r.action}</td>
                  <td className="px-4 py-2 font-mono text-xs">{r.ip ?? "—"}</td>
                  <td className="max-w-xs truncate px-4 py-2 text-xs text-muted" title={r.userAgent ?? undefined}>{r.userAgent ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
