import type { Metadata } from "next";
import { requireViewerPage } from "@/server/auth/viewer";
import { getTwoFactorStatus } from "@/server/auth/two-factor";
import { isStaff, STAFF_REAUTH_MINUTES } from "@/server/auth/types";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";
import {
  cancelTwoFactorAction, confirmTwoFactorAction, disableTwoFactorAction, regenerateRecoveryCodesAction, startTwoFactorAction,
} from "@/app/actions/two-factor";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, Panel, SectionTitle } from "@/components/ui/misc";
import { ActionForm, Field, FormAlert, Input, SubmitButton } from "@/components/ui/form";
import { CodeField, RecoveryCodesForm } from "@/components/two-factor";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.settings.security.title };
}

export default async function SecuritySettingsPage({ searchParams }: PageProps<"/settings/security">) {
  const { required } = await searchParams;
  const viewer = await requireViewerPage("/settings/security");
  const [status, { t, fmt }] = await Promise.all([getTwoFactorStatus(viewer), getI18n()]);
  const s = t.settings.security;
  const staff = isStaff(viewer);
  return (
    <div className="flex flex-col gap-4">
      {staff && !status.enabledAt && (
        <FormAlert kind={required === "staff" ? "error" : "info"}>{fill(s.staffRequired, { role: viewer.role === "ADMIN" ? s.roleAdmin : s.roleModerator })}</FormAlert>
      )}
      <Panel aria-labelledby="two-factor-title">
        <SectionTitle id="two-factor-title">{s.twoFactor}</SectionTitle>
        {status.enabledAt ? (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="success">{s.on}</Badge> {fill(s.onSince, { date: fmt.date(status.enabledAt) })}
          </p>
        ) : status.pending ? (
          <PendingSetup secret={status.pending.secret} uri={status.pending.uri} t={t} />
        ) : (
          <div className="flex flex-col items-start gap-3 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <Badge tone="warn">{s.off}</Badge> {s.offBody}
            </p>
            <ActionButton action={startTwoFactorAction} variant="primary">
              {s.setUp}
            </ActionButton>
          </div>
        )}
        {staff && <p className="mt-3 text-xs text-muted">{fill(s.staffReauth, { minutes: STAFF_REAUTH_MINUTES })}</p>}
      </Panel>
      {status.enabledAt && (
        <>
          <Panel aria-labelledby="recovery-title">
            <SectionTitle id="recovery-title">{s.recoveryTitle}</SectionTitle>
            <p className="mb-3 text-sm text-muted">
              {fmt.count(status.recoveryCodesLeft, s.recoveryLeft)} {s.recoveryReplace}
            </p>
            <RecoveryCodesForm action={regenerateRecoveryCodesAction} labels={t.auth.recoveryCodes} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <CodeField label={s.codeToConfirm} hint={s.codeHint} recovery />
              <SubmitButton variant="secondary">{s.createCodes}</SubmitButton>
            </RecoveryCodesForm>
          </Panel>
          <Panel aria-labelledby="disable-title">
            <SectionTitle id="disable-title">{s.disableTitle}</SectionTitle>
            <p className="mb-3 text-sm text-muted">
              {staff ? `${s.disableStaff} ` : ""}
              {s.disableBody}
            </p>
            <ActionForm action={disableTwoFactorAction} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field label={t.common.currentPassword} name="currentPassword">
                <Input name="currentPassword" type="password" autoComplete="current-password" required />
              </Field>
              <CodeField label={s.code} hint={s.codeHint} recovery />
              <SubmitButton variant="danger">{s.turnOff}</SubmitButton>
            </ActionForm>
          </Panel>
        </>
      )}
    </div>
  );
}

/** Shows the key for manual entry and as an otpauth:// link (opens the authenticator app on phones). */
function PendingSetup({ secret, uri, t }: { secret: string; uri: string; t: Messages }) {
  const s = t.settings.security;
  const grouped = secret.replace(/(.{4})/g, "$1 ").trim();
  return (
    <div className="flex flex-col gap-4 text-sm">
      <ol className="flex list-decimal flex-col gap-3 pl-5">
        <li>
          <p>{s.setupStep1}</p>
          <p className="mt-2">
            <a href={uri} className="link font-medium">
              {s.openInApp}
            </a>
          </p>
          <dl className="mt-2 grid gap-1 text-[13px] sm:grid-cols-[auto_1fr] sm:gap-x-3">
            <dt className="text-muted">{s.setupKey}</dt>
            <dd>
              <code className="select-all break-all rounded bg-sunken px-1.5 py-0.5 font-mono" aria-label={fill(s.setupKeyLabel, { key: secret.split("").join(" ") })}>
                {grouped}
              </code>
            </dd>
            <dt className="text-muted">{s.type}</dt>
            <dd>{s.typeValue}</dd>
          </dl>
        </li>
        <li>
          <p>{s.setupStep2}</p>
          <RecoveryCodesForm action={confirmTwoFactorAction} labels={t.auth.recoveryCodes} className="mt-2 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label={t.common.currentPassword} name="currentPassword">
              <Input name="currentPassword" type="password" autoComplete="current-password" required />
            </Field>
            <CodeField label={s.sixDigitCode} />
            <SubmitButton>{s.turnOn}</SubmitButton>
          </RecoveryCodesForm>
        </li>
      </ol>
      <div>
        <ActionButton action={cancelTwoFactorAction} variant="ghost">
          {s.cancelSetup}
        </ActionButton>
      </div>
    </div>
  );
}
