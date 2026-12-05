import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { confirmEmailChangeAction } from "@/app/actions/auth";

export const metadata: Metadata = { title: "Confirm your new email" };

/** Confirmation needs one click, so link scanners that prefetch URLs can't consume the token. */
export default async function ConfirmEmailChangePage({ searchParams }: PageProps<"/confirm-email-change">) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && token.length >= 20;
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">Confirm your new email</h1>
      {valid ? (
        <>
          <p className="mt-1 text-sm text-muted">Your account will use this address from now on, and other sessions will be signed out.</p>
          <ActionForm action={confirmEmailChangeAction} className="mt-5 flex flex-col">
            <input type="hidden" name="token" value={token} />
            <SubmitButton pendingLabel="Confirming…">Use this email</SubmitButton>
          </ActionForm>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted">
          This link is incomplete. Request the change again from your account settings.{" "}
          <Link href="/settings" className="link">
            Account settings
          </Link>
        </p>
      )}
    </div>
  );
}
