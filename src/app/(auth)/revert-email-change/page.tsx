import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { revertEmailChangeAction } from "@/app/actions/auth";

export const metadata: Metadata = { title: "Secure your account" };

/** One click, so link scanners that prefetch URLs can't consume the token. */
export default async function RevertEmailChangePage({ searchParams }: PageProps<"/revert-email-change">) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && token.length >= 20;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">Didn&apos;t change your email?</h1>
      {valid ? (
        <>
          <p className="mt-1 text-sm text-muted">
            We&apos;ll keep (or restore) this address on your account, sign out every session and clear your password. You&apos;ll get a link here to set a new
            one.
          </p>
          <ActionForm action={revertEmailChangeAction} className="mt-5 flex flex-col">
            <input type="hidden" name="token" value={token} />
            <SubmitButton pendingLabel="Securing…">Secure my account</SubmitButton>
          </ActionForm>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted">
          This link is incomplete. Open it again from the email we sent, or reset your password.{" "}
          <Link href="/forgot-password" className="link">
            Reset password
          </Link>
        </p>
      )}
    </div>
  );
}
