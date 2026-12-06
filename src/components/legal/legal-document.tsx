import { Suspense, type ReactNode } from "react";
import { getI18n } from "@/server/i18n";
import { formatLegalDate, isPlaceholder, legalStatusNotice, type LegalDocumentMeta } from "@/lib/legal";

export type LegalSection = { id: string; title: string; body: ReactNode };

/**
 * The legal texts stay in English until counsel approves a translation (I18N-05): in another language
 * a short note says the English text is the binding one. Empty in English, so nothing is shown.
 */
async function EnglishOnlyNotice() {
  const { locale, t } = await getI18n();
  if (!t.notices.legal.englishOnly) return null;
  return (
    <p role="note" lang={locale} className="mb-4 rounded border border-line bg-surface px-3 py-2 text-sm text-ink">
      {t.notices.legal.englishOnly}
    </p>
  );
}

/** Long-form legal text: status line, version, table of contents and numbered sections. */
export function LegalDocument({ meta, intro, sections }: { meta: LegalDocumentMeta; intro: ReactNode; sections: LegalSection[] }) {
  const notice = legalStatusNotice();
  return (
    <article lang="en" className="mx-auto max-w-2xl px-4 py-12 text-[15px] leading-relaxed text-ink-2">
      <Suspense fallback={null}>
        <EnglishOnlyNotice />
      </Suspense>
      {notice && (
        <p role="note" className="mb-4 inline-block rounded border border-line bg-warn-soft px-2 py-0.5 text-xs text-warn">
          {notice}
        </p>
      )}
      <h1 className="text-3xl font-semibold text-ink">{meta.title}</h1>
      <p className="mt-2 text-sm text-muted">
        Version {meta.version} · Effective <time dateTime={meta.effectiveDate}>{formatLegalDate(meta.effectiveDate)}</time>
      </p>
      <div className="mt-6 space-y-3">{intro}</div>
      <nav aria-labelledby="legal-toc" className="mt-8 rounded border border-line bg-surface px-4 py-3 text-sm">
        <h2 id="legal-toc" className="font-semibold text-ink">
          Contents
        </h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          {sections.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className="link">
                {s.title}
              </a>
            </li>
          ))}
        </ol>
      </nav>
      {sections.map((s, i) => (
        <section key={s.id} id={s.id} aria-labelledby={`${s.id}-title`} className="mt-10 scroll-mt-24">
          <h2 id={`${s.id}-title`} className="text-lg font-semibold text-ink">
            {i + 1}. {s.title}
          </h2>
          <div className="mt-2 space-y-3">{s.body}</div>
        </section>
      ))}
    </article>
  );
}

/** Subheading inside a section. */
export function H3({ children }: { children: ReactNode }) {
  return <h3 className="mt-5 font-semibold text-ink">{children}</h3>;
}

export function List({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1 pl-5">{children}</ul>;
}

/** Renders a configured legal fact; unfilled placeholders are highlighted so reviewers spot them. */
export function Fact({ value }: { value: string }) {
  if (!isPlaceholder(value)) return <>{value}</>;
  return <mark className="rounded bg-warn-soft px-1 font-mono text-[0.85em] text-warn">{value}</mark>;
}

/** An email fact rendered as a mailto link once it has been filled in. */
export function Email({ value }: { value: string }) {
  if (isPlaceholder(value)) return <Fact value={value} />;
  return (
    <a href={`mailto:${value}`} className="link">
      {value}
    </a>
  );
}
