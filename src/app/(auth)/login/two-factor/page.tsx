import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLoginChallengeToken, getViewer } from "@/server/auth/viewer";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { CodeField } from "@/components/two-factor";
import { twoFactorLoginAction } from "@/app/actions/auth";

export const metadata: Metadata = { title: "Two-factor authentication" };

/** Second sign-in step. Reached only with the challenge cookie the password step sets. */
export default async function TwoFactorLoginPage({ searchParams }: PageProps<"/login/two-factor">) {
  const { next, method } = await searchParams;
  if (await getViewer()) redirect("/feed");
  const nextPath = typeof next === "string" ? next : "";
  if (!(await getLoginChallengeToken())) redirect(nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login");
  const recovery = method === "recovery";
  const switchHref = `/login/two-factor?${new URLSearchParams({ ...(nextPath ? { next: nextPath } : {}), ...(recovery ? {} : { method: "recovery" }) }).toString()}`;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">Two-factor authentication</h1>
      <p className="mt-1 text-sm text-muted">
        {recovery ? "Enter one of the recovery codes you saved. Each code works once." : "Open your authenticator app and enter the 6-digit code for BeeHub."}
      </p>
      <ActionForm action={twoFactorLoginAction} className="mt-5 flex flex-col gap-4">
        <input type="hidden" name="next" value={nextPath} />
        <CodeField label={recovery ? "Recovery code" : "Authentication code"} recovery={recovery} autoFocus />
        <SubmitButton pendingLabel="Verifying…">Verify and sign in</SubmitButton>
      </ActionForm>
      <p className="mt-5 text-center text-sm text-muted">
        <Link href={switchHref} className="link">
          {recovery ? "Use your authenticator app instead" : "Lost your device? Use a recovery code"}
        </Link>
      </p>
      {recovery && (
        <p className="mt-2 text-center text-sm text-muted">
          <Link href="/contact#account-recovery" className="link">
            Lost your device and every recovery code?
          </Link>
        </p>
      )}
      <p className="mt-2 text-center text-sm text-muted">
        <Link href="/login" className="link">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}
