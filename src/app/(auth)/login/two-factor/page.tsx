import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLoginChallengeToken, getViewer } from "@/server/auth/viewer";
import { getI18n } from "@/server/i18n";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { CodeField } from "@/components/two-factor";
import { twoFactorLoginAction } from "@/app/actions/auth";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.auth.twoFactor.title };
}

/** Second sign-in step. Reached only with the challenge cookie the password step sets. */
export default async function TwoFactorLoginPage({ searchParams }: PageProps<"/login/two-factor">) {
  const { next, method } = await searchParams;
  if (await getViewer()) redirect("/feed");
  const nextPath = typeof next === "string" ? next : "";
  if (!(await getLoginChallengeToken())) redirect(nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login");
  const { t } = await getI18n();
  const f = t.auth.twoFactor;
  const recovery = method === "recovery";
  const switchHref = `/login/two-factor?${new URLSearchParams({ ...(nextPath ? { next: nextPath } : {}), ...(recovery ? {} : { method: "recovery" }) }).toString()}`;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{f.title}</h1>
      <p className="mt-1 text-sm text-muted">{recovery ? f.leadRecovery : f.leadApp}</p>
      <ActionForm action={twoFactorLoginAction} className="mt-5 flex flex-col gap-4">
        <input type="hidden" name="next" value={nextPath} />
        <CodeField label={recovery ? f.recoveryLabel : f.appLabel} recovery={recovery} autoFocus />
        <SubmitButton pendingLabel={f.pending}>{f.submit}</SubmitButton>
      </ActionForm>
      <p className="mt-5 text-center text-sm text-muted">
        <Link href={switchHref} className="link">
          {recovery ? f.useApp : f.useRecovery}
        </Link>
      </p>
      {recovery && (
        <p className="mt-2 text-center text-sm text-muted">
          <Link href="/contact#account-recovery" className="link">
            {f.lostEverything}
          </Link>
        </p>
      )}
      <p className="mt-2 text-center text-sm text-muted">
        <Link href="/login" className="link">
          {t.common.backToSignIn}
        </Link>
      </p>
    </div>
  );
}
