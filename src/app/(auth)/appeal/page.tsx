import type { Metadata } from "next";
import Link from "next/link";
import { ReportTarget } from "@/generated/prisma/enums";
import { ActionForm, Field, SubmitButton, Textarea } from "@/components/ui/form";
import { appealAction, suspensionAppealAction } from "@/app/actions/social";
import { requireViewerPage } from "@/server/auth/viewer";
import { getAppealableContent, isAppealTokenValid } from "@/server/appeals";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";

type AppealCopy = Messages["notices"]["appeal"];

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getI18n()).t.notices.appeal.metaTitle };
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-1 text-sm text-muted">{children}</p>
    </div>
  );
}

function MessageField({ t }: { t: AppealCopy }) {
  return (
    <Field label={t.messageLabel} name="message" hint={t.messageHint}>
      <Textarea name="message" rows={6} maxLength={2000} required autoFocus />
    </Field>
  );
}

/**
 * Members appeal removed content from the notice they received (signed in), and suspended
 * members appeal from the link in their suspension email (they can't sign in).
 */
export default async function AppealPage({ searchParams }: PageProps<"/appeal">) {
  const { token, type, id, sent } = await searchParams;
  const { t: all } = await getI18n();
  const t = all.notices.appeal;

  if (sent === "1") {
    return <Notice title={t.sentTitle}>{t.sentBody}</Notice>;
  }

  if (typeof token === "string") {
    if (token.length < 20 || !(await isAppealTokenValid(token))) {
      return <Notice title={t.invalidTitle}>{t.invalidBody}</Notice>;
    }
    return (
      <div className="panel p-6">
        <h1 className="text-xl font-semibold">{t.suspensionTitle}</h1>
        <p className="mt-1 text-sm text-muted">{t.suspensionLead}</p>
        <ActionForm action={suspensionAppealAction} className="mt-5 flex flex-col gap-4">
          <input type="hidden" name="token" value={token} />
          <MessageField t={t} />
          <SubmitButton pendingLabel={t.pending}>{t.submit}</SubmitButton>
        </ActionForm>
      </div>
    );
  }

  const targetType = typeof type === "string" && (Object.values(ReportTarget) as string[]).includes(type) ? (type as ReportTarget) : null;
  if (!targetType || typeof id !== "string" || !id) {
    return <Notice title={t.nothingTitle}>{t.openNotice}</Notice>;
  }
  const viewer = await requireViewerPage(`/appeal?type=${targetType}&id=${encodeURIComponent(id)}`);
  const content = await getAppealableContent(viewer, targetType, id);
  if (!content) {
    return <Notice title={t.nothingTitle}>{t.nothingHere}</Notice>;
  }
  const noun = all.notices.nouns[targetType];
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{fill(t.contentTitle, { noun })}</h1>
      <p className="mt-1 text-sm text-muted">{fill(t.contentLead, { noun })}</p>
      <ActionForm action={appealAction} className="mt-5 flex flex-col gap-4">
        <input type="hidden" name="targetType" value={targetType} />
        <input type="hidden" name="targetId" value={id} />
        <MessageField t={t} />
        <SubmitButton pendingLabel={t.pending}>{t.submit}</SubmitButton>
      </ActionForm>
      <Link href="/notifications" className="link mt-4 inline-block text-sm">
        {t.back}
      </Link>
    </div>
  );
}
