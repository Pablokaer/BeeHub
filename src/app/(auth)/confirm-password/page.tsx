import type { Metadata } from "next";
import Link from "next/link";
import { safeRedirect } from "@/lib/safe-redirect";
import { requireViewerPage } from "@/server/auth/viewer";
import { ActionForm, Field, Input, SubmitButton } from "@/components/ui/form";
import { confirmPasswordAction } from "@/app/actions/auth";

export const metadata: Metadata = { title: "Confirm your password" };

export default async function ConfirmPasswordPage({ searchParams }: PageProps<"/confirm-password">) {
  const { next } = await searchParams;
  const destination = safeRedirect(next);
  const viewer = await requireViewerPage(`/confirm-password?next=${encodeURIComponent(destination)}`);
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">Confirm it&apos;s you</h1>
      <p className="mt-1 text-sm text-muted">
        This action needs a recent password check. Enter the password for <span className="font-medium text-ink">{viewer.email}</span> to continue.
      </p>
      <ActionForm action={confirmPasswordAction} className="mt-5 flex flex-col gap-4">
        <input type="hidden" name="next" value={destination} />
        <Field label="Password" name="currentPassword">
          <Input name="currentPassword" type="password" autoComplete="current-password" required autoFocus />
        </Field>
        <SubmitButton pendingLabel="Checking…">Continue</SubmitButton>
      </ActionForm>
      <p className="mt-5 text-center text-sm text-muted">
        <Link href="/feed" className="link font-medium">
          Back to the feed
        </Link>
      </p>
    </div>
  );
}
