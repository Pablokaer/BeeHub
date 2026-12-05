import type { Metadata } from "next";
import { requireViewerPage } from "@/server/auth/viewer";
import { getTwoFactorStatus } from "@/server/auth/two-factor";
import { isStaff, STAFF_REAUTH_MINUTES } from "@/server/auth/types";
import { formatDate } from "@/lib/format";
import {
  cancelTwoFactorAction, confirmTwoFactorAction, disableTwoFactorAction, regenerateRecoveryCodesAction, startTwoFactorAction,
} from "@/app/actions/two-factor";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, Panel, SectionTitle } from "@/components/ui/misc";
import { ActionForm, Field, FormAlert, Input, SubmitButton } from "@/components/ui/form";
import { CodeField, RecoveryCodesForm } from "@/components/two-factor";

export const metadata: Metadata = { title: "Security settings" };

const CODE_HINT = "The 6-digit code from your authenticator app, or a recovery code.";

export default async function SecuritySettingsPage({ searchParams }: PageProps<"/settings/security">) {
  const { required } = await searchParams;
  const viewer = await requireViewerPage("/settings/security");
  const status = await getTwoFactorStatus(viewer);
  const staff = isStaff(viewer);
  return (
    <div className="flex flex-col gap-4">
      {staff && !status.enabledAt && (
        <FormAlert kind={required === "staff" ? "error" : "info"}>
          Your {viewer.role === "ADMIN" ? "admin" : "moderator"} role requires two-factor authentication. Set it up to use the moderation tools.
        </FormAlert>
      )}
      <Panel aria-labelledby="two-factor-title">
        <SectionTitle id="two-factor-title">Two-factor authentication</SectionTitle>
        {status.enabledAt ? (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="success">On</Badge> Since {formatDate(status.enabledAt)}. Signing in asks for a code from your authenticator app after your password.
          </p>
        ) : status.pending ? (
          <PendingSetup secret={status.pending.secret} uri={status.pending.uri} />
        ) : (
          <div className="flex flex-col items-start gap-3 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <Badge tone="warn">Off</Badge> Add a second step to signing in: a 6-digit code from an authenticator app such as 1Password, Google Authenticator, Microsoft Authenticator or Aegis.
            </p>
            <ActionButton action={startTwoFactorAction} variant="primary">
              Set up authenticator app
            </ActionButton>
          </div>
        )}
        {staff && (
          <p className="mt-3 text-xs text-muted">Staff tools also ask for a fresh code every {STAFF_REAUTH_MINUTES} minutes.</p>
        )}
      </Panel>
      {status.enabledAt && (
        <>
          <Panel aria-labelledby="recovery-title">
            <SectionTitle id="recovery-title">Recovery codes</SectionTitle>
            <p className="mb-3 text-sm text-muted">
              {status.recoveryCodesLeft} of 10 unused. Creating new codes makes the old ones stop working.
            </p>
            <RecoveryCodesForm action={regenerateRecoveryCodesAction} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <CodeField label="Code to confirm" hint={CODE_HINT} recovery />
              <SubmitButton variant="secondary">Create new codes</SubmitButton>
            </RecoveryCodesForm>
          </Panel>
          <Panel aria-labelledby="disable-title">
            <SectionTitle id="disable-title">Turn off two-factor authentication</SectionTitle>
            <p className="mb-3 text-sm text-muted">
              {staff ? "You won't be able to use the moderation tools until you set it up again. " : ""}
              Your password alone will be enough to sign in.
            </p>
            <ActionForm action={disableTwoFactorAction} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field label="Current password" name="currentPassword">
                <Input name="currentPassword" type="password" autoComplete="current-password" required />
              </Field>
              <CodeField label="Code" hint={CODE_HINT} recovery />
              <SubmitButton variant="danger">Turn off</SubmitButton>
            </ActionForm>
          </Panel>
        </>
      )}
    </div>
  );
}

/** Shows the key for manual entry and as an otpauth:// link (opens the authenticator app on phones). */
function PendingSetup({ secret, uri }: { secret: string; uri: string }) {
  const grouped = secret.replace(/(.{4})/g, "$1 ").trim();
  return (
    <div className="flex flex-col gap-4 text-sm">
      <ol className="flex list-decimal flex-col gap-3 pl-5">
        <li>
          <p>Add BeeHub to your authenticator app. On this device, open the link; otherwise choose “enter a setup key” in the app and type the key.</p>
          <p className="mt-2">
            <a href={uri} className="link font-medium">
              Open in authenticator app
            </a>
          </p>
          <dl className="mt-2 grid gap-1 text-[13px] sm:grid-cols-[auto_1fr] sm:gap-x-3">
            <dt className="text-muted">Setup key</dt>
            <dd>
              <code className="select-all break-all rounded bg-sunken px-1.5 py-0.5 font-mono" aria-label={`Setup key: ${secret.split("").join(" ")}`}>
                {grouped}
              </code>
            </dd>
            <dt className="text-muted">Type</dt>
            <dd>Time-based (TOTP), 6 digits, every 30 seconds</dd>
          </dl>
        </li>
        <li>
          <p>Confirm with your password and the 6-digit code the app shows.</p>
          <RecoveryCodesForm action={confirmTwoFactorAction} className="mt-2 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label="Current password" name="currentPassword">
              <Input name="currentPassword" type="password" autoComplete="current-password" required />
            </Field>
            <CodeField label="6-digit code" />
            <SubmitButton>Turn on</SubmitButton>
          </RecoveryCodesForm>
        </li>
      </ol>
      <div>
        <ActionButton action={cancelTwoFactorAction} variant="ghost">
          Cancel setup
        </ActionButton>
      </div>
    </div>
  );
}
