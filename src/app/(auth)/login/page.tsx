import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getViewer } from "@/server/auth/viewer";
import { getI18n } from "@/server/i18n";
import { challengeSiteKey } from "@/server/security/turnstile";
import { BotChallenge } from "@/components/bot-challenge";
import { ActionForm, Field, Input, SubmitButton } from "@/components/ui/form";
import { loginAction } from "@/app/actions/auth";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.auth.login.title };
}

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { next } = await searchParams;
  if (await getViewer()) redirect("/feed");
  const { t } = await getI18n();
  const l = t.auth.login;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{l.heading}</h1>
      <p className="mt-1 text-sm text-muted">{l.lead}</p>
      <ActionForm action={loginAction} className="mt-5 flex flex-col gap-4">
        <input type="hidden" name="next" value={typeof next === "string" ? next : ""} />
        <Field label={t.common.email} name="email">
          <Input name="email" type="email" autoComplete="email" required autoFocus />
        </Field>
        <Field label={t.common.password} name="password">
          <Input name="password" type="password" autoComplete="current-password" required />
        </Field>
        <div className="-mt-2 text-right">
          <Link href="/forgot-password" className="link text-[13px]">
            {l.forgot}
          </Link>
        </div>
        {/* Shown only after repeated failed sign-ins, when the server asks for it. */}
        <BotChallenge siteKey={challengeSiteKey()} action="login" whenAsked labels={t.auth.challenge} />
        <SubmitButton pendingLabel={l.pending}>{l.submit}</SubmitButton>
      </ActionForm>
      <p className="mt-5 text-center text-sm text-muted">
        {l.newHere}{" "}
        <Link href="/signup" className="link font-medium">
          {l.createAccount}
        </Link>
      </p>
    </div>
  );
}
