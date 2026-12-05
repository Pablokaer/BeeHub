import type { Metadata } from "next";
import Link from "next/link";
import { getI18n } from "@/server/i18n";
import { ActionForm, Field, Input, SubmitButton } from "@/components/ui/form";
import { resetPasswordAction } from "@/app/actions/auth";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.auth.reset.title };
}

export default async function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  const { token } = await searchParams;
  const { t } = await getI18n();
  const r = t.auth.reset;
  if (typeof token !== "string" || token.length < 20) {
    return (
      <div className="panel p-6">
        <h1 className="text-xl font-semibold">{r.invalidTitle}</h1>
        <p className="mt-1 text-sm text-muted">{r.invalidBody}</p>
        <Link href="/forgot-password" className="link mt-4 inline-block text-sm">
          {r.requestNew}
        </Link>
      </div>
    );
  }
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{r.title}</h1>
      <p className="mt-1 text-sm text-muted">{r.lead}</p>
      <ActionForm action={resetPasswordAction} className="mt-5 flex flex-col gap-4">
        <input type="hidden" name="token" value={token} />
        <Field label={t.common.newPassword} name="password" hint={r.hint}>
          <Input name="password" type="password" autoComplete="new-password" required autoFocus />
        </Field>
        <Field label={r.repeat} name="confirm">
          <Input name="confirm" type="password" autoComplete="new-password" required />
        </Field>
        <SubmitButton pendingLabel={r.pending}>{r.submit}</SubmitButton>
      </ActionForm>
    </div>
  );
}
