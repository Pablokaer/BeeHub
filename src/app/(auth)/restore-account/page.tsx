import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { restoreAccountAction } from "@/app/actions/auth";

export const metadata: Metadata = { title: "Keep your account" };

/** Restoring needs one click, so link scanners that prefetch URLs can't consume the token. */
export default async function RestoreAccountPage({ searchParams }: PageProps<"/restore-account">) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && token.length >= 20;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">Keep your account</h1>
      {valid ? (
        <>
          <p className="mt-1 text-sm text-muted">Your account is scheduled for deletion. Cancel the deletion to keep your profile, posts and connections.</p>
          <ActionForm action={restoreAccountAction} className="mt-5 flex flex-col">
            <input type="hidden" name="token" value={token} />
            <SubmitButton pendingLabel="Restoring…">Keep my account</SubmitButton>
          </ActionForm>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted">
          This link is incomplete. You can also keep your account by signing in before the deletion date.{" "}
          <Link href="/login" className="link">
            Sign in
          </Link>
        </p>
      )}
    </div>
  );
}
