import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { env } from "@/server/env";
import { HONEYPOT_FIELD } from "@/server/security/bot-check";
import { SUPPORT_CATEGORIES, TAKEDOWN_CHECKLIST, resolveContactAddresses, type SupportCategoryKey } from "@/lib/contact";
import { siteConfig } from "@/lib/constants";
import { submitSupportRequestAction } from "@/app/actions/support";
import { ActionForm, Field, Input, Select, SubmitButton, Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";

export const metadata: Metadata = {
  title: "Contact us",
  description: `How to reach the ${siteConfig.name} team: support, account recovery, abuse and content removal requests, privacy and security reports.`,
};

const h2 = "text-xl font-semibold text-ink";

/**
 * Public contact page (LAUNCH-10): the team addresses (read at request time from SUPPORT_EMAIL and
 * friends, src/lib/contact.ts), what a takedown notice must contain, how account recovery works, and a
 * form anyone can use, members or not.
 */
export default function ContactPage() {
  return (
    <article className="mx-auto max-w-2xl px-4 py-12 text-[15px] leading-relaxed text-ink-2">
      <h1 className="text-3xl font-semibold text-ink">Contact us</h1>
      <p className="mt-3">
        Write to the address that fits, or use the <a href="#contact-form" className="link">form below</a>. You don&apos;t need an account. A person reads every message.
      </p>

      <Suspense fallback={<Skeleton className="mt-6 h-40 w-full" />}>
        <Addresses />
      </Suspense>

      <section aria-labelledby="account-recovery" className="mt-10 space-y-3">
        <h2 id="account-recovery" className={h2}>
          Can&apos;t get into your account?
        </h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <b>Forgot your password?</b> Reset it yourself from <Link href="/forgot-password" className="link">the sign-in page</Link>.
          </li>
          <li>
            <b>Lost your authenticator app?</b> Sign in with one of the recovery codes you saved when you turned on two-factor authentication.
          </li>
          <li>
            <b>Lost your authenticator and every recovery code, or no longer have access to your email inbox?</b> Use the form with &ldquo;I can&apos;t get into my account&rdquo;. If you
            can, write from the address on your account. Tell us your username and what you lost.
          </li>
        </ul>
        <p>
          Before changing anything, our team checks that you own the account, through channels we choose, and may ask for details only the owner would know. That can take a
          few days, and we may decline if we can&apos;t be sure: this protects you from someone pretending to be you. We will <b>never</b> ask for your password, an authentication
          code or a recovery code. Once you are verified, we sign out every session, clear the password and email you a link to set a new one; every address on the account is
          told.
        </p>
      </section>

      <section aria-labelledby="takedown" className="mt-10 space-y-3">
        <h2 id="takedown" className={h2}>
          Abuse reports and content removal requests
        </h2>
        <p>
          Members can report a post, comment, profile or message with its <b>Report</b> button. Anyone, member or not, can send a removal request (takedown notice) with the
          form below or to the abuse address. To act on it we need:
        </p>
        <ol className="list-decimal space-y-2 pl-5">
          {TAKEDOWN_CHECKLIST.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
        <p>
          Our rules are in the <Link href="/terms" className="link">Terms</Link>. We reply to the address you give, and may ask for more details before deciding.
        </p>
      </section>

      <section aria-labelledby="privacy-security" className="mt-10 space-y-3">
        <h2 id="privacy-security" className={h2}>
          Privacy and security
        </h2>
        <p>
          To exercise your rights under the LGPD (access, correction, deletion, portability and the others in art. 18), write to the privacy address or use the form. You can
          also download your data and delete your account yourself in <Link href="/settings/data" className="link">Settings</Link>. Our{" "}
          <Link href="/privacy" className="link">Privacy Policy</Link> names our data protection officer.
        </p>
        <p>
          Found a security vulnerability? Write to the security address with the steps to reproduce it. Please give us a reasonable time to fix it before disclosing it, and don&apos;t
          access other people&apos;s data or disrupt the service while testing.
        </p>
      </section>

      <section aria-labelledby="contact-form" className="panel mt-10 p-6">
        <h2 id="contact-form" className={h2}>
          Send us a message
        </h2>
        <p className="mt-1 text-sm text-muted">We reply by email. We don&apos;t send anything to the address you give until a person answers.</p>
        <ActionForm action={submitSupportRequestAction} className="mt-5 flex flex-col gap-4" resetOnSuccess>
          <Field label="What is it about?" name="category">
            <Select name="category" required defaultValue="">
              <option value="" disabled>
                Choose one
              </option>
              {(Object.keys(SUPPORT_CATEGORIES) as SupportCategoryKey[]).map((c) => (
                <option key={c} value={c}>
                  {SUPPORT_CATEGORIES[c].label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Your name" name="name">
            <Input name="name" autoComplete="name" required maxLength={120} />
          </Field>
          <Field label="Your email" name="email" hint="Where we reply. For account recovery, the address on your account if you still have it.">
            <Input name="email" type="email" autoComplete="email" required maxLength={254} />
          </Field>
          <Field label="Link to the content concerned" name="url" optional hint="Required for content removal requests: the address of the post, profile or page.">
            <Input name="url" type="url" inputMode="url" maxLength={500} placeholder="https://" />
          </Field>
          <Field label="Subject" name="subject">
            <Input name="subject" required maxLength={150} />
          </Field>
          <Field label="Message" name="message" hint="At least 20 characters. Never include passwords or authentication codes.">
            <Textarea name="message" rows={7} required maxLength={5000} />
          </Field>
          {/* Honeypot (src/server/security/bot-check.ts): hidden from people and assistive technology. */}
          <div aria-hidden="true" className="absolute -left-[10000px] top-auto size-px overflow-hidden">
            <label>
              Leave this empty
              <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" defaultValue="" />
            </label>
          </div>
          {/* Bot challenge hook: PR #155 renders its widget here once merged. */}
          <SubmitButton pendingLabel="Sending…">Send message</SubmitButton>
        </ActionForm>
      </section>
    </article>
  );
}

/** Read per request, not at build time: each deployment sets its own addresses. */
async function Addresses() {
  await connection();
  const a = resolveContactAddresses(env());
  const rows = [
    { label: "Support and account recovery", email: a.support },
    { label: "Abuse reports and content removal (takedown) requests", email: a.abuse },
    { label: "Privacy and personal data requests (LGPD), data protection officer", email: a.privacy },
    { label: "Security vulnerabilities", email: a.security },
  ];
  return (
    <dl className="mt-6 divide-y divide-line rounded border border-line bg-surface px-4">
      {rows.map((r) => (
        <div key={r.label} className="flex flex-col gap-0.5 py-3 sm:flex-row sm:justify-between sm:gap-4">
          <dt className="text-sm text-muted">{r.label}</dt>
          <dd>
            <a href={`mailto:${r.email}`} className="link break-all">
              {r.email}
            </a>
          </dd>
        </div>
      ))}
    </dl>
  );
}
