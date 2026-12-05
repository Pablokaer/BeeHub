import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { unsubscribeAction } from "@/app/actions/email";
import { notificationTypeLabels } from "@/lib/constants";
import { supportEmail } from "@/server/env";
import { isUnsubscribeScope, verifyUnsubscribeToken, type UnsubscribeScope } from "@/server/mail/unsubscribe-token";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false } };

const describe = (scope: UnsubscribeScope) =>
  scope === "ALL" ? "all notification emails" : `emails about ${notificationTypeLabels[scope].toLowerCase()}`;

/**
 * Unsubscribing from the link in a digest needs no sign-in, but one click: GET never changes anything,
 * so link scanners that prefetch URLs can't unsubscribe anyone. Mailbox providers use the RFC 8058
 * endpoint (POST /api/email/unsubscribe) instead. Security emails can't be turned off here.
 */
export default async function UnsubscribePage({ searchParams }: PageProps<"/unsubscribe">) {
  const { token, done } = await searchParams;
  const claim = verifyUnsubscribeToken(token);
  const support = supportEmail();
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">Unsubscribe</h1>
      {typeof done === "string" && isUnsubscribeScope(done) ? (
        <p className="mt-1 text-sm text-muted" role="status">
          Done: you will no longer receive {describe(done)}. In-app notifications and important account emails (sign-in, password and security notices) are not
          affected. You can turn emails back on in{" "}
          <Link href="/settings/notifications" className="link">
            notification settings
          </Link>
          .
        </p>
      ) : claim ? (
        <>
          <p className="mt-1 text-sm text-muted">Stop receiving {describe(claim.scope)}? Important account emails (sign-in, password and security notices) will still be sent.</p>
          <ActionForm action={unsubscribeAction} className="mt-5 flex flex-col">
            <input type="hidden" name="token" value={token as string} />
            <SubmitButton pendingLabel="Unsubscribing…">Unsubscribe</SubmitButton>
          </ActionForm>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted">
          This unsubscribe link is invalid or has expired. Sign in to choose which emails you get in{" "}
          <Link href="/settings/notifications" className="link">
            notification settings
          </Link>
          , or write to <a href={`mailto:${support}`} className="link">{support}</a>.
        </p>
      )}
    </div>
  );
}
