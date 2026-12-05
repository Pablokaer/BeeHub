import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/server/auth/viewer";
import { findAccountForRecovery, RECOVERY_REASON_MIN } from "@/server/auth/recovery";
import { recoverAccountAction } from "@/app/actions/recovery";
import { timeAgo } from "@/lib/format";
import { ActionForm, Checkbox, Field, FormAlert, Input, SubmitButton, Textarea } from "@/components/ui/form";
import { Badge, KeyValue, PageHeader, Panel } from "@/components/ui/misc";
import { CodeField } from "@/components/two-factor";

export const metadata: Metadata = { title: "Account recovery" };

/**
 * Staff-assisted account recovery (LAUNCH-10), its own route under the staff console so it stays out of
 * the shared moderation tabs. ADMIN only. The procedure, and the identity checks that must happen out of
 * band first, are in docs/ops/account-recovery.md; this page only executes the reset.
 */
export default async function AccountRecoveryPage({ searchParams }: PageProps<"/moderation/recovery">) {
  const { q } = await searchParams;
  const query = typeof q === "string" ? q.slice(0, 254) : "";
  const viewer = await requireStaffPage(query ? `/moderation/recovery?q=${encodeURIComponent(query)}` : "/moderation/recovery");
  if (viewer.role !== "ADMIN") notFound();
  const account = query ? await findAccountForRecovery(viewer, query) : null;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow={<Link href="/moderation" className="link">Moderation</Link>}
        title="Account recovery"
        description="For a member who lost their email inbox, or their authenticator and every recovery code. Admins only."
      />
      <FormAlert kind="info">
        Use this only after verifying the requester&apos;s identity out of band, as the account recovery runbook (docs/ops/account-recovery.md) describes. A message, a
        name or a matching email alone is not proof. Never ask for or set a password: the member sets a new one from the link we email.
      </FormAlert>

      <Panel className="p-4">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-60 flex-1 flex-col gap-1.5 text-[13px] font-medium text-ink-2">
            Username or exact email
            <input
              name="q"
              defaultValue={query}
              required
              maxLength={254}
              autoComplete="off"
              className="h-9 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink"
            />
          </label>
          <button type="submit" className="h-9 rounded-md border border-line-strong bg-surface px-4 text-sm font-medium">
            Find account
          </button>
        </form>
      </Panel>

      {query && !account && <p className="mt-4 text-sm text-muted">No account with that username or email.</p>}
      {account && <Account account={account} />}
    </div>
  );
}

type Found = NonNullable<Awaited<ReturnType<typeof findAccountForRecovery>>>;

function Account({ account }: { account: Found }) {
  const twoFactorOn = !!account.twoFactor?.enabledAt;
  const blocked = account.status === "SUSPENDED";
  return (
    <>
      <Panel className="mt-4 p-4" aria-labelledby="recovery-account">
        <h2 id="recovery-account" className="text-sm font-semibold">
          {account.profile?.displayName ?? account.username} <span className="font-normal text-muted">@{account.username}</span>{" "}
          {account.role !== "USER" && <Badge tone="warn">{account.role}</Badge>} {blocked && <Badge tone="danger">suspended</Badge>}
        </h2>
        <div className="mt-3">
          <KeyValue
            items={[
              { label: "Email", value: `${account.email}${account.emailVerifiedAt ? " (verified)" : " (not verified)"}` },
              ...(account.pendingEmail ? [{ label: "Pending email change", value: account.pendingEmail }] : []),
              { label: "Status", value: account.status },
              { label: "Two-factor", value: twoFactorOn ? `on, ${account._count.recoveryCodes} recovery codes left` : "off" },
              { label: "Active sessions", value: String(account._count.sessions) },
              { label: "Joined", value: timeAgo(account.createdAt) },
              { label: "Last sign-in", value: account.lastLoginAt ? timeAgo(account.lastLoginAt) : "never" },
            ]}
          />
        </div>
      </Panel>

      {account.recoveries.length > 0 && (
        <Panel className="mt-4 p-4" aria-labelledby="recovery-history">
          <h2 id="recovery-history" className="text-sm font-semibold">
            Earlier recoveries of this account
          </h2>
          <p className="mt-1 text-xs text-muted">Repeated requests are a warning sign: someone may be trying to take the account over.</p>
          <ul className="mt-2 flex flex-col gap-2 text-[13px]">
            {account.recoveries.map((r) => {
              const m = (r.metadata ?? {}) as { reason?: string; twoFactorReset?: boolean; emailReplaced?: boolean };
              return (
                <li key={r.id} className="rounded-md bg-sunken p-2.5">
                  <span className="text-muted">
                    {timeAgo(r.createdAt)} by @{r.actor?.username ?? "deleted"} · {[m.twoFactorReset && "two-factor reset", m.emailReplaced && "email replaced"].filter(Boolean).join(", ") || "sign-in reset"}
                  </span>
                  {m.reason && <span className="mt-1 block">{m.reason}</span>}
                </li>
              );
            })}
          </ul>
        </Panel>
      )}

      {blocked ? (
        <p className="mt-4 text-sm text-muted">This account is suspended. A suspended account can&apos;t be recovered; lift the suspension first if that is right.</p>
      ) : (
        <Panel className="mt-4 p-4" aria-labelledby="recovery-form">
          <h2 id="recovery-form" className="text-sm font-semibold">
            Recover this account
          </h2>
          <p className="mt-1 text-xs text-muted">
            Every session is signed out, every emailed link stops working and the password is cleared. The member gets a link to set a new password at the account&apos;s
            address (the new one if you replace it), a notice at every address involved, and an in-app notice. Your reason is kept in the audit log.
          </p>
          <ActionForm action={recoverAccountAction} className="mt-4 flex flex-col gap-4" resetOnSuccess>
            <input type="hidden" name="userId" value={account.id} />
            <Field label="What to recover" name="resetTwoFactor">
              <div className="flex flex-col gap-2">
                <Checkbox
                  name="resetTwoFactor"
                  label="Turn off two-factor authentication"
                  description={twoFactorOn ? "Lost authenticator and recovery codes. The member can turn it on again after signing in." : "Two-factor is already off for this account."}
                />
              </div>
            </Field>
            <Field label="Replace the email address" name="newEmail" optional hint="Lost inbox only. The reset link goes to this address, so it must be one you confirmed belongs to the member.">
              <Input name="newEmail" type="email" autoComplete="off" maxLength={254} />
            </Field>
            <Field label="Reason" name="reason" hint={`At least ${RECOVERY_REASON_MIN} characters: the support ticket or reference, what you checked, how and when. Kept in the audit log; the member doesn't see it.`}>
              <Textarea name="reason" rows={4} required maxLength={1000} />
            </Field>
            <Field label={`Type the username (${account.username}) to confirm`} name="confirmUsername">
              <Input name="confirmUsername" autoComplete="off" required maxLength={60} />
            </Field>
            <Field label="Identity check" name="identityVerified">
              <Checkbox name="identityVerified" label="I verified the requester's identity out of band, as the runbook requires" />
            </Field>
            <CodeField label="Your authentication code" hint="A fresh code from your authenticator app (or one of your recovery codes) confirms this recovery." recovery />
            <SubmitButton variant="danger" pendingLabel="Recovering…">
              Recover account
            </SubmitButton>
          </ActionForm>
        </Panel>
      )}
    </>
  );
}
