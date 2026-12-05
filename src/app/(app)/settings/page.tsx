import type { Metadata } from "next";
import Link from "next/link";
import { requireViewerPage, getSessionToken } from "@/server/auth/viewer";
import { getPendingEmail, listSessions } from "@/server/auth/service";
import { getI18n } from "@/server/i18n";
import { sha256 } from "@/server/security/crypto";
import { fill } from "@/lib/i18n/text";
import { cancelEmailChangeAction, changeEmailAction, changePasswordAction, revokeOtherSessionsAction, revokeSessionAction } from "@/app/actions/settings";
import { resendVerificationAction } from "@/app/actions/auth";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { ActionButton } from "@/components/ui/action-button";
import { Badge, Panel, SectionTitle } from "@/components/ui/misc";
import { ActionForm, Field, Input, SubmitButton } from "@/components/ui/form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.settings.account.title };
}

export default async function AccountSettingsPage() {
  const viewer = await requireViewerPage("/settings");
  const [sessions, token, pendingEmail, { t, locale, fmt }] = await Promise.all([listSessions(viewer), getSessionToken(), getPendingEmail(viewer), getI18n()]);
  const a = t.settings.account;
  const currentHash = token ? sha256(token) : null;
  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <SectionTitle>{a.email}</SectionTitle>
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          {viewer.email} {viewer.emailVerified ? <Badge tone="success">{a.verified}</Badge> : <Badge tone="warn">{a.notVerified}</Badge>}
          {!viewer.emailVerified && (
            <ActionButton action={resendVerificationAction} variant="ghost">
              {a.resend}
            </ActionButton>
          )}
        </p>
        {pendingEmail && (
          <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-muted">
            {fill(a.pendingChange, { email: pendingEmail })}
            <ActionButton action={cancelEmailChangeAction} variant="ghost">
              {a.cancelChange}
            </ActionButton>
          </p>
        )}
        <ActionForm action={changeEmailAction} resetOnSuccess className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Field label={a.newEmail} name="email">
            <Input name="email" type="email" autoComplete="email" required />
          </Field>
          <Field label={t.common.currentPassword} name="currentPassword">
            <Input name="currentPassword" type="password" autoComplete="current-password" required />
          </Field>
          <SubmitButton variant="secondary">{a.changeEmail}</SubmitButton>
        </ActionForm>
      </Panel>
      <Panel>
        <SectionTitle>{a.password}</SectionTitle>
        <ActionForm action={changePasswordAction} resetOnSuccess className="grid gap-3 sm:grid-cols-3 sm:items-end">
          <Field label={t.common.currentPassword} name="currentPassword">
            <Input name="currentPassword" type="password" autoComplete="current-password" required />
          </Field>
          <Field label={t.common.newPassword} name="password">
            <Input name="password" type="password" autoComplete="new-password" required minLength={10} />
          </Field>
          <Field label={a.repeatNewPassword} name="confirm">
            <Input name="confirm" type="password" autoComplete="new-password" required />
          </Field>
          <div className="sm:col-span-3 flex justify-end">
            <SubmitButton variant="secondary">{a.changePassword}</SubmitButton>
          </div>
        </ActionForm>
      </Panel>
      <Panel aria-labelledby="language-title">
        <SectionTitle id="language-title">{t.language.settingsTitle}</SectionTitle>
        <p className="mb-3 text-sm text-muted">{t.language.settingsBody}</p>
        <LanguageSwitcher current={locale} label={t.language.label} className="text-sm" />
      </Panel>
      <Panel>
        <SectionTitle action={sessions.length > 1 && <ActionButton action={revokeOtherSessionsAction} variant="ghost">{a.signOutOthers}</ActionButton>}>{a.sessions}</SectionTitle>
        <ul className="divide-y divide-line">
          {sessions.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="truncate">{s.userAgent ?? a.unknownDevice}</p>
                <p className="text-xs text-muted" data-testid="session-details">
                  {fill(a.sessionDetails, { ip: s.ip ?? a.unknownIp, date: fmt.date(s.createdAt), ago: fmt.timeAgo(s.lastSeenAt) })}
                </p>
              </div>
              {s.tokenHash === currentHash ? (
                <Badge tone="accent">{a.thisDevice}</Badge>
              ) : (
                <ActionButton action={revokeSessionAction} fields={{ id: s.id }} variant="ghost">
                  {a.signOut}
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      </Panel>
      <Panel>
        <SectionTitle>{a.methods}</SectionTitle>
        <p className="text-sm text-muted">
          {viewer.twoFactorEnabled ? a.methodsPasswordAndApp : a.methodsPassword}{" "}
          <Link href="/settings/security" className="link">
            {viewer.twoFactorEnabled ? a.manageTwoFactor : a.enableTwoFactor}
          </Link>
          . {a.externalPlanned}
        </p>
      </Panel>
    </div>
  );
}
