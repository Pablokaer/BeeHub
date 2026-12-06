import { Check, Info, X } from "lucide-react";
import type { MatchReason, MatchResult } from "@/lib/matching-engine";
import { matchLabel, matchReasonText } from "@/lib/matching-engine";
import { fill } from "@/lib/i18n/text";
import { getI18n } from "@/server/i18n";
import { cn } from "./ui/cn";

/** Match reasons worded in the request's language (I18N-07, #243). */
export async function reasonTexts(reasons: Pick<MatchReason, "key" | "values">[]): Promise<string[]> {
  const { t } = await getI18n();
  return reasons.map((r) => matchReasonText(r, { reasons: t.projects.match.reasons, labels: t.projects.labels }));
}

export async function MatchBadge({ score }: { score: number }) {
  const m = (await getI18n()).t.projects.match;
  const tone = score >= 75 ? "bg-success-soft text-success" : score >= 55 ? "bg-accent-soft text-accent" : "bg-sunken text-ink-2";
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[12px] font-medium", tone)} title={fill(m.scoreTitle, { score })}>
      <span className="font-mono">{score}</span>
      <span>{matchLabel(score, m)}</span>
    </span>
  );
}

/** Explains a compatibility score: every factor that contributed (or held it back). */
export async function MatchExplainer({ match, title }: { match: MatchResult; title?: string }) {
  const m = (await getI18n()).t.projects.match;
  const heading = title ?? m.explainerTitle;
  const texts = await reasonTexts(match.reasons);
  return (
    <section aria-label={heading} className="panel p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{heading}</h2>
        <MatchBadge score={match.score} />
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden>
        <div className="h-full rounded-full bg-accent" style={{ width: `${match.score}%` }} />
      </div>
      <ul className="mt-3 flex flex-col gap-1.5 text-[13px]">
        {match.reasons.map((r, i) => (
          <li key={i} className="flex items-start gap-2">
            {r.positive ? <Check className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden /> : <X className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />}
            <span className={r.positive ? "text-ink-2" : "text-muted"}>{texts[i]}</span>
          </li>
        ))}
        {match.reasons.length === 0 && (
          <li className="flex items-start gap-2 text-muted">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {m.empty}
          </li>
        )}
      </ul>
    </section>
  );
}
