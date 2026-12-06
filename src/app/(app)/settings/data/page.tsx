import type { Metadata } from "next";
import { Download } from "lucide-react";
import { requireViewerPage } from "@/server/auth/viewer";
import { getI18n } from "@/server/i18n";
import { fill, rich } from "@/lib/i18n/text";
import { deactivateAccountAction, deleteAccountAction } from "@/app/actions/settings";
import { Panel, SectionTitle } from "@/components/ui/misc";
import { ActionForm, Field, Input, SubmitButton } from "@/components/ui/form";
import { buttonClass } from "@/components/ui/button";
import { env } from "@/server/env";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.settings.data.title };
}

export default async function DataSettingsPage() {
  await requireViewerPage("/settings/data");
  const { t } = await getI18n();
  const s = t.settings.data;
  const graceDays = env().ACCOUNT_DELETION_GRACE_DAYS;
  return (
    <div className="flex flex-col gap-4">
      <Panel>
        <SectionTitle>{s.downloadTitle}</SectionTitle>
        <p className="text-sm text-muted">
          {rich(s.downloadBody, {
            policy: (
              <a href="/privacy" className="underline">
                {s.policyLink}
              </a>
            ),
          })}
        </p>
        <a href="/api/me/export" className={buttonClass("secondary", "sm", "mt-3")} download>
          <Download className="size-4" aria-hidden /> {s.download}
        </a>
      </Panel>
      <Panel>
        <SectionTitle>{s.deactivateTitle}</SectionTitle>
        <p className="text-sm text-muted">{s.deactivateBody}</p>
        <ActionForm action={deactivateAccountAction} className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <Field label={s.confirmPassword} name="currentPassword">
            <Input name="currentPassword" type="password" autoComplete="current-password" required />
          </Field>
          <SubmitButton variant="secondary">{s.deactivate}</SubmitButton>
        </ActionForm>
      </Panel>
      <Panel className="border-danger/40">
        <SectionTitle>{s.deleteTitle}</SectionTitle>
        <p className="text-sm text-muted">{fill(s.deleteBody, { days: graceDays })}</p>
        <ActionForm action={deleteAccountAction} className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Field label={s.typeDelete} name="confirm">
            <Input name="confirm" required autoComplete="off" />
          </Field>
          <Field label={s.yourPassword} name="currentPassword">
            <Input name="currentPassword" type="password" autoComplete="current-password" required />
          </Field>
          <SubmitButton variant="danger">{s.delete}</SubmitButton>
        </ActionForm>
      </Panel>
    </div>
  );
}
