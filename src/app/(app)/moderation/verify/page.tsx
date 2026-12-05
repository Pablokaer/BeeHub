import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requireViewerPage } from "@/server/auth/viewer";
import { isStaff, STAFF_REAUTH_MINUTES } from "@/server/auth/types";
import { safeRedirect } from "@/lib/safe-redirect";
import { stepUpAction } from "@/app/actions/two-factor";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { Panel } from "@/components/ui/misc";
import { CodeField } from "@/components/two-factor";

export const metadata: Metadata = { title: "Confirm it's you" };

/** Step-up re-authentication for staff tools: a fresh second-factor code every few minutes. */
export default async function StaffVerifyPage({ searchParams }: PageProps<"/moderation/verify">) {
  const { next } = await searchParams;
  const viewer = await requireViewerPage("/moderation/verify");
  if (!isStaff(viewer)) notFound();
  if (!viewer.twoFactorEnabled) redirect("/settings/security?required=staff");
  return (
    <div className="mx-auto max-w-md">
      <Panel aria-labelledby="verify-title" className="p-6">
        <h1 id="verify-title" className="text-xl font-semibold">
          Confirm it&apos;s you
        </h1>
        <p className="mt-1 text-sm text-muted">
          Moderation tools need a code from your authenticator app at least every {STAFF_REAUTH_MINUTES} minutes.
        </p>
        <ActionForm action={stepUpAction} className="mt-5 flex flex-col gap-4">
          <input type="hidden" name="next" value={safeRedirect(next, "/moderation")} />
          <CodeField label="Authentication code" hint="The 6-digit code from your authenticator app, or a recovery code." recovery autoFocus />
          <SubmitButton pendingLabel="Verifying…">Continue</SubmitButton>
        </ActionForm>
      </Panel>
    </div>
  );
}
