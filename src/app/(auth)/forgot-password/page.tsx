import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { getI18n } from "@/server/i18n";
import { challengeSiteKey } from "@/server/security/turnstile";
import { BotChallenge } from "@/components/bot-challenge";
import { ActionForm, Field, Input, SubmitButton } from "@/components/ui/form";
import { forgotPasswordAction } from "@/app/actions/auth";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.auth.forgot.title };
}

export default async function ForgotPasswordPage() {
  // The challenge is configured at run time, not when the page is built.
  await connection();
  const { t } = await getI18n();
  const f = t.auth.forgot;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{f.title}</h1>
      <p className="mt-1 text-sm text-muted">{f.lead}</p>
      <ActionForm action={forgotPasswordAction} className="mt-5 flex flex-col gap-4" resetOnSuccess>
        <Field label={t.common.email} name="email">
          <Input name="email" type="email" autoComplete="email" required autoFocus />
        </Field>
        <BotChallenge siteKey={challengeSiteKey()} action="password-reset" labels={t.auth.challenge} />
        <SubmitButton pendingLabel={f.pending}>{f.submit}</SubmitButton>
      </ActionForm>
      <p className="mt-5 text-center text-sm">
        <Link href="/login" className="link">
          {t.common.backToSignIn}
        </Link>
      </p>
    </div>
  );
}
