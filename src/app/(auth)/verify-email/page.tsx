import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { verifyEmailAction } from "@/app/actions/auth";
import { getI18n } from "@/server/i18n";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getI18n()).t.notices.verifyEmail.title };
}

/** Confirmation needs one click, so link scanners that prefetch URLs can't consume the token. */
export default async function VerifyEmailPage({ searchParams }: PageProps<"/verify-email">) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && token.length >= 20;
  const t = (await getI18n()).t.notices.verifyEmail;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{t.title}</h1>
      {valid ? (
        <>
          <p className="mt-1 text-sm text-muted">{t.lead}</p>
          <ActionForm action={verifyEmailAction} className="mt-5 flex flex-col">
            <input type="hidden" name="token" value={token} />
            <SubmitButton pendingLabel={t.pending}>{t.submit}</SubmitButton>
          </ActionForm>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted">
          {t.incomplete}{" "}
          <Link href="/login" className="link">
            {t.signIn}
          </Link>
        </p>
      )}
    </div>
  );
}
