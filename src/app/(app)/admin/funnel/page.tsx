import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireViewerPage } from "@/server/auth/viewer";
import { isStaff } from "@/server/auth/types";
import { FUNNEL_STEPS, funnelReport, type FunnelStepRow } from "@/server/funnel";
import { PageHeader, Panel } from "@/components/ui/misc";

export const metadata: Metadata = { title: "Activation funnel" };

// Cohort weeks are UTC calendar weeks, so label them in UTC too.
const weekFmt = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const pctFmt = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 0 });

export default async function FunnelPage() {
  const viewer = await requireViewerPage("/admin/funnel");
  if (!isStaff(viewer)) notFound();
  const report = await funnelReport(viewer);
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Activation funnel"
        description="Members who signed up each week (UTC, from Monday) and how many of them have reached each step so far. Percentages compare a step with the one before it."
      />
      <Panel className="overflow-x-auto p-0">
        <table className="w-full text-[13px]">
          <caption className="sr-only">Activation funnel by weekly signup cohort, last {report.cohorts.length} weeks</caption>
          <thead className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" className="px-4 py-2 font-semibold">Signup week</th>
              {FUNNEL_STEPS.map((s) => (
                <th key={s.type} scope="col" className="px-4 py-2 text-right font-semibold">{s.label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {report.cohorts.map((c) => (
              <tr key={c.week}>
                <th scope="row" className="whitespace-nowrap px-4 py-2 text-left font-medium">
                  <time dateTime={c.week}>{weekFmt.format(new Date(`${c.week}T00:00:00Z`))}</time>
                </th>
                {c.steps.map((s) => <StepCell key={s.type} step={s} />)}
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-line font-semibold">
            <tr>
              <th scope="row" className="px-4 py-2 text-left">All {report.cohorts.length} weeks</th>
              {report.total.map((s) => <StepCell key={s.type} step={s} />)}
            </tr>
          </tfoot>
        </table>
      </Panel>
      <p className="mt-3 text-xs text-muted">
        Each member counts once per step, from the first time they reached it. Steps can happen in any order, so a step can exceed the one before it. Counting started when the funnel was introduced; earlier activity is not included.
      </p>
    </div>
  );
}

function StepCell({ step }: { step: FunnelStepRow }) {
  return (
    <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">
      {step.users}
      {step.conversion !== null && <span className="ml-1.5 text-xs text-muted">({pctFmt.format(step.conversion)}<span className="sr-only"> of the previous step</span>)</span>}
    </td>
  );
}
