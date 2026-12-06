import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/ui/form";
import { unsubscribeAction } from "@/app/actions/email";
import { getI18n } from "@/server/i18n";
import { fill, rich } from "@/lib/i18n/text";
import { supportEmail } from "@/server/env";
import { isUnsubscribeScope, verifyUnsubscribeToken, type UnsubscribeScope } from "@/server/mail/unsubscribe-token";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getI18n()).t.notices.unsubscribe.title, robots: { index: false } };
}

/**
 * Unsubscribing from the link in a digest needs no sign-in, but one click: GET never changes anything,
 * so link scanners that prefetch URLs can't unsubscribe anyone. Mailbox providers use the RFC 8058
 * endpoint (POST /api/email/unsubscribe) instead. Security emails can't be turned off here.
 */
export default async function UnsubscribePage({ searchParams }: PageProps<"/unsubscribe">) {
  const { token, done } = await searchParams;
  const claim = verifyUnsubscribeToken(token);
  const support = supportEmail();
  const { t: all } = await getI18n();
  const t = all.notices.unsubscribe;
  const describe = (scope: UnsubscribeScope) =>
    scope === "ALL" ? t.all : fill(t.category, { category: all.settings.notifications.types[scope].toLowerCase() });
  const settings = (
    <Link href="/settings/notifications" className="link">
      {t.settingsLink}
    </Link>
  );
  return (
    <div className="panel p-6">
      <h1 className="text-xl font-semibold">{t.title}</h1>
      {typeof done === "string" && isUnsubscribeScope(done) ? (
        <p className="mt-1 text-sm text-muted" role="status">
          {rich(t.done, { what: describe(done), settings })}
        </p>
      ) : claim ? (
        <>
          <p className="mt-1 text-sm text-muted">{fill(t.confirm, { what: describe(claim.scope) })}</p>
          <ActionForm action={unsubscribeAction} className="mt-5 flex flex-col">
            <input type="hidden" name="token" value={token as string} />
            <SubmitButton pendingLabel={t.pending}>{t.submit}</SubmitButton>
          </ActionForm>
        </>
      ) : (
        <p className="mt-1 text-sm text-muted">
          {rich(t.invalid, {
            settings,
            email: (
              <a href={`mailto:${support}`} className="link">
                {support}
              </a>
            ),
          })}
        </p>
      )}
    </div>
  );
}
