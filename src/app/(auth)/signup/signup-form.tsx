"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { MailCheck } from "lucide-react";
import { ActionForm, Checkbox, Field, Input, SubmitButton } from "@/components/ui/form";
import { signupAction } from "@/app/actions/auth";
import { BotChallenge } from "@/components/bot-challenge";
import { MINIMUM_AGE } from "@/lib/legal";
import { fill, rich } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";

/**
 * Core credentials only; links and other details are added on the profile setup page. The answer is
 * the same whether or not the address is registered, so it is shown in place of the form.
 * The page passes the copy in the request's language.
 */
export function SignupForm({
  challengeSiteKey,
  t,
  common,
  challenge,
}: {
  challengeSiteKey: string | null;
  t: Messages["auth"]["signup"];
  common: Messages["common"];
  challenge: Messages["auth"]["challenge"];
}) {
  const [sent, setSent] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The form is replaced by the panel: move focus to it so keyboard and screen-reader users follow.
  useEffect(() => {
    if (sent) heading.current?.focus();
  }, [sent]);
  if (sent) {
    return (
      <div role="status" className="mt-5 flex flex-col items-center gap-3 rounded-md bg-sunken p-5 text-center">
        <MailCheck aria-hidden className="size-8 text-accent" />
        <h2 ref={heading} tabIndex={-1} className="font-semibold outline-none">
          {t.checkInbox}
        </h2>
        <p className="text-sm text-muted">{sent}</p>
        <p className="text-xs text-muted">
          {rich(t.nothingArrived, {
            retry: (
              <button type="button" className="link" onClick={() => setSent(null)}>
                {t.tryAgain}
              </button>
            ),
          })}
        </p>
      </div>
    );
  }
  return (
    <ActionForm action={signupAction} successToast={false} onSuccess={(s) => setSent((s?.ok && s.message) || t.checkInboxFallback)} className="mt-5 flex flex-col gap-4">
      <Field label={t.name} name="displayName">
        <Input name="displayName" autoComplete="name" required autoFocus minLength={2} maxLength={80} />
      </Field>
      <Field label={common.email} name="email">
        <Input name="email" type="email" autoComplete="email" required />
      </Field>
      <Field label={common.password} name="password" hint={t.passwordHint}>
        <Input name="password" type="password" autoComplete="new-password" required minLength={10} />
      </Field>
      {/* Age attestation (LAUNCH-11): required, checked again by signupSchema and signup(). */}
      <Checkbox name="ageConfirmed" label={fill(t.ageConfirm, { age: MINIMUM_AGE })} required />
      <BotChallenge siteKey={challengeSiteKey} action="signup" labels={challenge} />
      <SubmitButton pendingLabel={t.pending}>{t.submit}</SubmitButton>
      <p className="text-center text-xs text-muted">
        {rich(t.agree, {
          terms: (
            <Link href="/terms" className="link" target="_blank">
              {common.terms}
              <span className="sr-only">{common.opensInNewTab}</span>
            </Link>
          ),
          privacy: (
            <Link href="/privacy" className="link" target="_blank">
              {common.privacyPolicy}
              <span className="sr-only">{common.opensInNewTab}</span>
            </Link>
          ),
        })}
      </p>
    </ActionForm>
  );
}
