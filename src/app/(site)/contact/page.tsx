import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { env } from "@/server/env";
import { getI18n } from "@/server/i18n";
import { HONEYPOT_FIELD } from "@/server/security/bot-check";
import { SUPPORT_CATEGORIES, resolveContactAddresses, type SupportCategoryKey } from "@/lib/contact";
import { rich } from "@/lib/i18n/text";
import type { Messages } from "@/lib/i18n/messages/en";
import { submitSupportRequestAction } from "@/app/actions/support";
import { ActionForm, Field, Input, Select, SubmitButton, Textarea } from "@/components/ui/form";
import { Skeleton } from "@/components/ui/misc";

type ContactCopy = Messages["notices"]["contact"];

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.notices.contact.title, description: t.notices.contact.metaDescription };
}

const h2 = "text-xl font-semibold text-ink";
const articleClass = "mx-auto max-w-2xl px-4 py-12 text-[15px] leading-relaxed text-ink-2";

/**
 * Public contact page (LAUNCH-10): the team addresses (read at request time from SUPPORT_EMAIL and
 * friends, src/lib/contact.ts), what a takedown notice must contain, how account recovery works, and a
 * form anyone can use, members or not. The copy follows the request's language (I18N-05), so it
 * streams in behind a boundary.
 */
export default function ContactPage() {
  return (
    <Suspense fallback={<article className={articleClass} aria-busy="true"><Skeleton className="h-96 w-full" /></article>}>
      <ContactContent />
    </Suspense>
  );
}

async function ContactContent() {
  const t = (await getI18n()).t.notices.contact;
  return (
    <article className={articleClass}>
      <h1 className="text-3xl font-semibold text-ink">{t.title}</h1>
      <p className="mt-3">
        {rich(t.intro, {
          form: (
            <a href="#contact-form" className="link">
              {t.formLink}
            </a>
          ),
        })}
      </p>

      <Suspense fallback={<Skeleton className="mt-6 h-40 w-full" />}>
        <Addresses t={t} />
      </Suspense>

      <section aria-labelledby="account-recovery" className="mt-10 space-y-3">
        <h2 id="account-recovery" className={h2}>
          {t.recoveryTitle}
        </h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <b>{t.forgotTitle}</b>{" "}
            {rich(t.forgotBody, {
              signIn: (
                <Link href="/forgot-password" className="link">
                  {t.forgotLink}
                </Link>
              ),
            })}
          </li>
          <li>
            <b>{t.lostAppTitle}</b> {t.lostAppBody}
          </li>
          <li>
            <b>{t.lostAllTitle}</b> {t.lostAllBody}
          </li>
        </ul>
        <p>{rich(t.recoveryProcess, { never: <b>{t.never}</b> })}</p>
      </section>

      <section aria-labelledby="takedown" className="mt-10 space-y-3">
        <h2 id="takedown" className={h2}>
          {t.takedownTitle}
        </h2>
        <p>{rich(t.takedownIntro, { report: <b>{t.report}</b> })}</p>
        <ol className="list-decimal space-y-2 pl-5">
          {t.takedownChecklist.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ol>
        <p>
          {rich(t.takedownOutro, {
            terms: (
              <Link href="/terms" className="link">
                {t.termsLink}
              </Link>
            ),
          })}
        </p>
      </section>

      <section aria-labelledby="privacy-security" className="mt-10 space-y-3">
        <h2 id="privacy-security" className={h2}>
          {t.privacyTitle}
        </h2>
        <p>
          {rich(t.privacyBody, {
            settings: (
              <Link href="/settings/data" className="link">
                {t.settingsLink}
              </Link>
            ),
            policy: (
              <Link href="/privacy" className="link">
                {t.policyLink}
              </Link>
            ),
          })}
        </p>
        <p>{t.securityBody}</p>
      </section>

      <section aria-labelledby="contact-form" className="panel mt-10 p-6">
        <h2 id="contact-form" className={h2}>
          {t.formTitle}
        </h2>
        <p className="mt-1 text-sm text-muted">{t.formLead}</p>
        <ActionForm action={submitSupportRequestAction} className="mt-5 flex flex-col gap-4" resetOnSuccess>
          <Field label={t.category} name="category">
            <Select name="category" required defaultValue="">
              <option value="" disabled>
                {t.chooseOne}
              </option>
              {(Object.keys(SUPPORT_CATEGORIES) as SupportCategoryKey[]).map((c) => (
                <option key={c} value={c}>
                  {t.categories[c]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t.name} name="name">
            <Input name="name" autoComplete="name" required maxLength={120} />
          </Field>
          <Field label={t.email} name="email" hint={t.emailHint}>
            <Input name="email" type="email" autoComplete="email" required maxLength={254} />
          </Field>
          <Field label={t.url} name="url" optional hint={t.urlHint}>
            <Input name="url" type="url" inputMode="url" maxLength={500} placeholder="https://" />
          </Field>
          <Field label={t.subject} name="subject">
            <Input name="subject" required maxLength={150} />
          </Field>
          <Field label={t.message} name="message" hint={t.messageHint}>
            <Textarea name="message" rows={7} required maxLength={5000} />
          </Field>
          {/* Honeypot (src/server/security/bot-check.ts): hidden from people and assistive technology. */}
          <div aria-hidden="true" className="absolute -left-[10000px] top-auto size-px overflow-hidden">
            <label>
              {t.honeypot}
              <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" defaultValue="" />
            </label>
          </div>
          {/* Bot challenge hook: PR #155 renders its widget here once merged. */}
          <SubmitButton pendingLabel={t.pending}>{t.submit}</SubmitButton>
        </ActionForm>
      </section>
    </article>
  );
}

/** Read per request, not at build time: each deployment sets its own addresses. */
async function Addresses({ t }: { t: ContactCopy }) {
  await connection();
  const a = resolveContactAddresses(env());
  const rows = [
    { label: t.addresses.support, email: a.support },
    { label: t.addresses.abuse, email: a.abuse },
    { label: t.addresses.privacy, email: a.privacy },
    { label: t.addresses.security, email: a.security },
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
