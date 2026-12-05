"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { MailCheck } from "lucide-react";
import { ActionForm, Checkbox, Field, Input, SubmitButton } from "@/components/ui/form";
import { signupAction } from "@/app/actions/auth";
import { BotChallenge } from "@/components/bot-challenge";
import { MINIMUM_AGE } from "@/lib/legal";

/**
 * Core credentials only; links and other details are added on the profile setup page. The answer is
 * the same whether or not the address is registered, so it is shown in place of the form.
 */
export function SignupForm({ challengeSiteKey }: { challengeSiteKey: string | null }) {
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
          Check your inbox
        </h2>
        <p className="text-sm text-muted">{sent}</p>
        <p className="text-xs text-muted">
          Nothing arrived after a few minutes? Check your spam folder, or{" "}
          <button type="button" className="link" onClick={() => setSent(null)}>
            try again
          </button>
          .
        </p>
      </div>
    );
  }
  return (
    <ActionForm action={signupAction} successToast={false} onSuccess={(s) => setSent((s?.ok && s.message) || "Check your inbox.")} className="mt-5 flex flex-col gap-4">
      <Field label="Name" name="displayName">
        <Input name="displayName" autoComplete="name" required autoFocus minLength={2} maxLength={80} />
      </Field>
      <Field label="Email" name="email">
        <Input name="email" type="email" autoComplete="email" required />
      </Field>
      <Field label="Password" name="password" hint="At least 10 characters. A short sentence works well.">
        <Input name="password" type="password" autoComplete="new-password" required minLength={10} />
      </Field>
      {/* Age attestation (LAUNCH-11): required, checked again by signupSchema and signup(). */}
      <Checkbox name="ageConfirmed" label={`I am at least ${MINIMUM_AGE} years old`} required />
      <BotChallenge siteKey={challengeSiteKey} action="signup" />
      <SubmitButton pendingLabel="Creating account…">Create account</SubmitButton>
      <p className="text-center text-xs text-muted">
        By creating an account you agree to the{" "}
        <Link href="/terms" className="link" target="_blank">
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="link" target="_blank">
          Privacy Policy
        </Link>
        .
      </p>
    </ActionForm>
  );
}
