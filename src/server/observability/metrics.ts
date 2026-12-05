import "server-only";

/**
 * Minimal in-process metrics (counters and histograms) rendered in the Prometheus text format by
 * GET /api/metrics. No dependency and no exporter: each process keeps its own values, so scrape every
 * instance (the worker process has no HTTP server; its job outcomes show up in the queue gauges that
 * /api/metrics reads from the database). See docs/OBSERVABILITY.md.
 */

type Labels = Record<string, string>;

type Metric =
  | { kind: "counter"; name: string; help: string; values: Map<string, { labels: Labels; value: number }> }
  | { kind: "histogram"; name: string; help: string; buckets: number[]; values: Map<string, { labels: Labels; counts: number[]; sum: number; count: number }> };

// One registry per process, shared by every copy of this module (see context.ts).
const globalForMetrics = globalThis as unknown as { __metrics?: Map<string, Metric> };
const registry = (globalForMetrics.__metrics ??= new Map<string, Metric>());

const keyOf = (labels: Labels) => JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));

export function counter(name: string, help: string) {
  let m = registry.get(name);
  if (!m) registry.set(name, (m = { kind: "counter", name, help, values: new Map() }));
  const metric = m as Extract<Metric, { kind: "counter" }>;
  return {
    inc(labels: Labels = {}, by = 1) {
      const k = keyOf(labels);
      const v = metric.values.get(k);
      if (v) v.value += by;
      else metric.values.set(k, { labels, value: by });
    },
  };
}

/** Latency buckets in seconds, from 5 ms to 10 s. */
export const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export function histogram(name: string, help: string, buckets: number[] = LATENCY_BUCKETS) {
  let m = registry.get(name);
  if (!m) registry.set(name, (m = { kind: "histogram", name, help, buckets, values: new Map() }));
  const metric = m as Extract<Metric, { kind: "histogram" }>;
  return {
    observe(labels: Labels, value: number) {
      const k = keyOf(labels);
      let v = metric.values.get(k);
      if (!v) metric.values.set(k, (v = { labels, counts: metric.buckets.map(() => 0), sum: 0, count: 0 }));
      metric.buckets.forEach((b, i) => {
        if (value <= b) v.counts[i] = (v.counts[i] ?? 0) + 1;
      });
      v.sum += value;
      v.count++;
    },
  };
}

const escapeLabel = (v: string) => v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');

function labelText(labels: Labels, extra?: Labels) {
  const all = { ...labels, ...extra };
  const parts = Object.entries(all).map(([k, v]) => `${k}="${escapeLabel(v)}"`);
  return parts.length ? `{${parts.join(",")}}` : "";
}

/** A gauge sample computed at scrape time (e.g. from the database), rendered after the registry. */
export type GaugeSample = { name: string; help: string; samples: { labels: Labels; value: number }[] };

/** Every metric in the Prometheus text exposition format (version 0.0.4). */
export function renderPrometheus(gauges: GaugeSample[] = []): string {
  const lines: string[] = [];
  for (const m of registry.values()) {
    lines.push(`# HELP ${m.name} ${m.help}`, `# TYPE ${m.name} ${m.kind}`);
    if (m.kind === "counter") {
      for (const v of m.values.values()) lines.push(`${m.name}${labelText(v.labels)} ${v.value}`);
    } else {
      for (const v of m.values.values()) {
        m.buckets.forEach((b, i) => lines.push(`${m.name}_bucket${labelText(v.labels, { le: String(b) })} ${v.counts[i]}`));
        lines.push(`${m.name}_bucket${labelText(v.labels, { le: "+Inf" })} ${v.count}`);
        lines.push(`${m.name}_sum${labelText(v.labels)} ${v.sum}`, `${m.name}_count${labelText(v.labels)} ${v.count}`);
      }
    }
  }
  for (const g of gauges) {
    lines.push(`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} gauge`);
    for (const s of g.samples) lines.push(`${g.name}${labelText(s.labels)} ${s.value}`);
  }
  return lines.join("\n") + "\n";
}

/** Clears every value (tests). */
export function resetMetrics() {
  for (const m of registry.values()) m.values.clear();
}

// --- The application's metrics ---

/** Route handlers (handleApi) and server actions (runAction), by outcome: ok, client_error, server_error. */
export const requestsTotal = counter("beehub_requests_total", "Route handler and server action calls by kind and outcome.");
export const requestDuration = histogram("beehub_request_duration_seconds", "Duration of route handler and server action calls.");
/** Errors handed to the error reporter, by source (api, action, render, job, scheduler, worker, client). */
export const errorsTotal = counter("beehub_errors_total", "Unhandled errors by source.");
/** Reports delivered by the built-in log/OpenTelemetry reporter (reporters.ts), by source and event. */
export const errorReportsTotal = counter("beehub_error_reports_total", "Error reports delivered by the built-in log/OpenTelemetry reporter, by source and event.");
export const jobsTotal = counter("beehub_jobs_total", "Background jobs run by this process, by type and outcome (done, failed, dead).");
export const jobDuration = histogram("beehub_job_duration_seconds", "Duration of background jobs run by this process.", [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300]);
export const dbQueryDuration = histogram("beehub_db_query_duration_seconds", "Duration of database queries (when METRICS_TOKEN is set).");
/** CSP violation reports received at /api/csp-report, by effective directive and disposition (enforce, report). */
export const cspViolationsTotal = counter("beehub_csp_violations_total", "Content Security Policy violations reported by browsers, by directive and disposition.");
