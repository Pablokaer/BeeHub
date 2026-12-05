import type { Metadata } from "next";
import Link from "next/link";
import { ReportTarget } from "@/generated/prisma/enums";
import { ActionForm, Field, SubmitButton, Textarea } from "@/components/ui/form";
import { appealAction, suspensionAppealAction } from "@/app/actions/social";
import { requireViewerPage } from "@/server/auth/viewer";
import { getAppealableContent, isAppealTokenValid } from "@/server/appeals";

export const metadata: Metadata = { title: "Appeal a moderation decision" };

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="mt-1 text-sm text-muted">{children}</p>
    </div>
  );
}

function MessageField() {
  return (
    <Field label="Why should we reconsider?" name="message" hint="Between 10 and 2,000 characters. Another moderator will read it.">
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

  if (sent === "1") {
    return <Notice title="Appeal sent">Another moderator will review it and we&apos;ll email you the outcome.</Notice>;
  }

  if (typeof token === "string") {
    if (token.length < 20 || !(await isAppealTokenValid(token))) {
      return <Notice title="Link not valid">This appeal link is invalid, was already used or has expired.</Notice>;
    }
    return (
      <div className="panel p-6">
        <h1 className="text-xl font-semibold">Appeal your suspension</h1>
        <p className="mt-1 text-sm text-muted">Tell us why you think the suspension of your account was a mistake. You can send one appeal per suspension.</p>
        <ActionForm action={suspensionAppealAction} className="mt-5 flex flex-col gap-4">
          <input type="hidden" name="token" value={token} />
          <MessageField />
          <SubmitButton pendingLabel="Sending…">Send appeal</SubmitButton>
        </ActionForm>
      </div>
    );
  }

  const targetType = typeof type === "string" && (Object.values(ReportTarget) as string[]).includes(type) ? (type as ReportTarget) : null;
  if (!targetType || typeof id !== "string" || !id) {
    return <Notice title="Nothing to appeal">Open the moderation notice you received to appeal a decision.</Notice>;
  }
  const viewer = await requireViewerPage(`/appeal?type=${targetType}&id=${encodeURIComponent(id)}`);
  const content = await getAppealableContent(viewer, targetType, id);
  if (!content) {
    return <Notice title="Nothing to appeal">There&apos;s no moderation decision about your content to appeal here.</Notice>;
  }
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">Appeal the removal of your {content.noun}</h1>
      <p className="mt-1 text-sm text-muted">Another moderator will review the decision. If they agree with you, your {content.noun} is restored.</p>
      <ActionForm action={appealAction} className="mt-5 flex flex-col gap-4">
        <input type="hidden" name="targetType" value={targetType} />
        <input type="hidden" name="targetId" value={id} />
        <MessageField />
        <SubmitButton pendingLabel="Sending…">Send appeal</SubmitButton>
      </ActionForm>
      <Link href="/notifications" className="link mt-4 inline-block text-sm">
        Back to notifications
      </Link>
    </div>
  );
}
