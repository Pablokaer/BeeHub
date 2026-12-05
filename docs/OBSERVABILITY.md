# Observability

How to follow a request through the logs, see latency and error rates, and get alerted when something breaks. Everything here is vendor-neutral: JSON logs on stdout, opt-in OpenTelemetry tracing over OTLP, a Prometheus text endpoint and a pluggable error reporter (built-in log/OpenTelemetry adapter, browser errors included). Choosing and wiring an error tracker and a metrics/alerting stack is a deployment decision (see [Left to the operator](#left-to-the-operator)).

## Request ids and log context

- `src/proxy.ts` gives every page and server action request an `x-request-id`: the incoming header when it looks like an id (8 to 128 characters of `A-Z a-z 0-9 . _ : -`, so a load balancer's id is kept), otherwise a random UUID. It is forwarded to the app as a request header and echoed on the response.
- Route handlers (`/api/*`) are not proxied, so their request bodies (uploads) are not buffered in memory. `handleApi` reads the same header or generates an id, and echoes it on the response. On `/api` the id therefore comes straight from the client or load balancer when it sends one: it is accepted if it passes the same format check, so a client can choose the id its own request is logged under (it cannot inject anything into a log line). Do not treat `requestId` as trusted or unique across requests.
- `runAction` and `handleApi` run their body inside an AsyncLocalStorage context (`src/server/observability/context.ts`). Every `logger` call in that context, including in services it calls, adds `requestId` to the line.
- The job runner runs each job in a context with `jobId` and `jobType`, so log lines from the services a job calls (mail, notifications) carry them.
- Errors that escape rendering are logged by `onRequestError` (`src/instrumentation.ts`) as `request.unhandled` with the proxy's `requestId`, the route and the path (without its query string).
- The error boundaries (`error.tsx`, `global-error.tsx`) show the error's `digest` to the user as "Reference: …". It is the `digest` of the same failure in that log line and in the tracker report, so support can find it from what a user reads out. Errors thrown only in the browser (a Client Component failing after hydration) have no digest and are not sent to the tracker; they appear in the browser console.
- When tracing is on, every log line written inside a span also carries `traceId`, so a log line leads to its trace.

Limit: Next.js has no hook that wraps a page render, so a log line written by a Server Component outside `runAction` (not an error) has no `requestId`. Errors during rendering do have one.

A log line looks like this:

```json
{"ts":"2026-12-04T10:00:00.000Z","level":"error","event":"api.unhandled","requestId":"0b9c...","err":{"name":"PrismaClientKnownRequestError"}}
```

In production `err` keeps only the error name (driver and SMTP messages can embed values). To find everything one request did, filter on `requestId`; for a job, on `jobId`.

## Error reporting

Vendor-neutral: no tracker SDK is installed. `src/server/observability/reporter.ts` defines the interface and the no-op default:

```ts
type ErrorReporter = { report(report: ErrorReport): void | Promise<void> };
setErrorReporter(reporter); // null restores the no-op
```

`installErrorReporter()` (`src/server/observability/reporters.ts`) installs the adapter named by `ERROR_REPORTER`. It runs in `register()` (`src/instrumentation.ts`, after the production environment check and graceful shutdown, before OpenTelemetry) and at the start of `scripts/worker.ts`.

| `ERROR_REPORTER` | Adapter |
| --- | --- |
| `otel` (default) | Built in, works out of the box. For each report it writes one `error.reported` log line (through the logger, so the OPS-04 redaction applies again: `source`, `reportedEvent`, `err`, `digest`, `requestId`/`jobId`, `release`, `tags`), records the exception on the active OpenTelemetry span and sets the span status to error (when tracing is on), and counts `beehub_error_reports_total{source,event}` |
| `none` | The no-op: errors are still logged by their callers and counted in `beehub_errors_total` |

An unknown name logs `error_reporter.unknown` and falls back to `otel`; a factory that throws logs `error_reporter.install_failed` and keeps `otel`, so a broken tracker setup never stops the process from starting. Every report is counted in `beehub_errors_total{source}` whichever adapter is installed.

These failures are reported:

| Source | Event | Where |
| --- | --- | --- |
| `api` | `api.unhandled` | `handleApi` (500 responses) |
| `action` | `action.unhandled` | `runAction` |
| `render`, `api`, `action` | `request.unhandled` | `onRequestError`: errors Next.js caught itself (rendering, handlers without `handleApi`) |
| `job` | `job.failed`, `job.dead`, `job.dead_hook_failed`, `jobs.inline_failed` | job runner (each failed attempt and the final one, including a lock that expired) |
| `scheduler` | `job.failed`, `job.dead` (tag `task`), `scheduled_task.lock_lost` | `scheduled-task` jobs and the advisory lock heartbeat |
| `worker` | `worker.loop_failed`, `worker.crashed`, `worker.uncaught_exception`, `worker.unhandled_rejection` | `scripts/worker.ts` (the last two exit with code 1 after reporting, as Node.js does by default) |
| `client` | `client.error` (tags `kind`: `error`, `unhandledrejection` or `boundary`; `boundary`; `section`) | the browser, through `POST /api/client-errors` |

Domain errors (`AppError`: validation, not found, forbidden, rate limited) are expected outcomes and are not reported.

**Scrubbing (OPS-04).** A report holds the error's name, its message and stack passed through the log scrubber (`scrubText`, `src/server/security/log-redact.ts`: URLs, plain and percent-encoded email addresses, `token`/`password`/`secret`/`code`/`key`/`sig` parameters, bearer tokens, JWTs and public IP addresses replaced), the Next.js `digest`, the `requestId` or `jobId`, the `release` and short primitive tags (method, route pattern such as `/(site)/u/[username]` but never the concrete path, job type, attempt, task name). It never includes headers, cookies, request bodies, job payloads or user records. Keep it that way in an adapter: do not attach the request or the current user.

**Release.** Set `APP_RELEASE` (for example the git SHA of the build) and every report carries it as `release`. Values other than letters, digits and `. _ + -` (up to 64) are ignored.

### Browser errors

`src/instrumentation-client.ts` runs before hydration and listens for `error` and `unhandledrejection`; the error boundaries (`src/app/(app)/error.tsx`, `src/app/global-error.tsx`) report what they catch. Both go through `reportClientError` (`src/lib/client-errors.ts`), which:

- sends only the error's name, message (500 characters) and stack (4,000), the `digest` of a server error, the first segment of the path (`/u`, never `/u/janedoe`) and the boundary name. No cookies, user id, query string, page title, form values or DOM content;
- removes this site's origin from stacks (file names stay as `/_next/static/...`), strips query strings and fragments after paths, and replaces other URLs, email addresses and token-like parameters before anything leaves the browser;
- ignores errors from scripts of other origins (browser extensions, opaque "Script error.");
- sends each distinct error once, at most 10 per page load, with `fetch(..., { keepalive: true, credentials: "same-origin" })`.

`POST /api/client-errors` (`src/app/api/client-errors/route.ts`, authz matrix EP-05) accepts reports from anyone, signed in or not, but only from the site itself: the `Origin` must be `APP_URL` or one of `ALLOWED_ORIGINS` (`assertSameOrigin`), a `Sec-Fetch-Site` other than `same-origin` is refused, and the body must be `application/json` of at most 8 KB (413 beyond). The schema (`src/server/observability/client-errors.ts`) drops unknown fields; the report is logged as `client.error`, scrubbed again on the server and handed to the reporter. It is rate-limited per client address (`clientError`, 30 per 10 minutes, keyed by a hash of the address) when `TRUSTED_PROXY_HOPS` identifies it, otherwise against one site-wide budget (`clientErrorGlobal`, 300 per 10 minutes). The answer is 204. It needs no CSP change: the request is same-origin (`connect-src 'self'`) and the instrumentation is a bundled script, not an inline one. A client outside a browser can forge `Origin`, so treat browser reports as untrusted signals, not evidence.

A server error caught by an error boundary is reported twice: once on the server (`request.unhandled`, with the real message) and once from the browser (`client.error`, with Next.js's generic message). The `digest` links the two, and is the reference the user sees.

### Plugging in an error tracker

Add an adapter to `ERROR_REPORTERS` in `src/server/observability/reporters.ts` and select it with `ERROR_REPORTER`. No other file changes: both processes install it, and browser errors reach it through `/api/client-errors`. For example with Sentry (`npm install @sentry/node`; not installed by default):

```ts
// src/server/observability/reporters.ts
export const ERROR_REPORTERS: Record<string, () => ErrorReporter | Promise<ErrorReporter>> = {
  otel: () => otelLogReporter,
  none: () => noopReporter,
  sentry: async () => {
    if (!process.env.SENTRY_DSN) throw new Error("ERROR_REPORTER=sentry needs SENTRY_DSN");
    const Sentry = await import("@sentry/node");
    // sendDefaultPii stays false; the report is already scrubbed.
    Sentry.init({ dsn: process.env.SENTRY_DSN, release: process.env.APP_RELEASE, sendDefaultPii: false });
    return {
      report: (r) => {
        otelLogReporter.report(r); // keep the log line, span event and counter
        const err = Object.assign(new Error(r.error.message), { name: r.error.name, stack: r.error.stack });
        Sentry.captureException(err, { tags: { source: r.source, event: r.event, ...r.tags }, extra: { requestId: r.requestId, jobId: r.jobId, digest: r.error.digest } });
      },
    };
  },
};
```

Then set `ERROR_REPORTER=sentry` and `SENTRY_DSN` in both the app and the worker, and add `SENTRY_DSN` to `src/server/env.ts` and `.env.example` (and the tracker to `PROCESSORS.logging` in `src/lib/legal.ts`). Browser errors need no browser SDK and no CSP change, since they still go to `/api/client-errors`. If a factory throws (here: no DSN), the built-in adapter stays installed. A reporter should queue and return quickly: request handlers await it. `reportError` never throws, even if the reporter does.

## Metrics

`GET /api/metrics` returns the Prometheus text format when called with `Authorization: Bearer $METRICS_TOKEN` (404 while `METRICS_TOKEN` is empty, 403 with a wrong token). There is no dependency: counters and histograms live in process memory (`src/server/observability/metrics.ts`).

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `beehub_requests_total` | counter | `kind` (`api`, `action`), `outcome` (`ok`, `client_error`, `server_error`) | Route handler (`handleApi`) and server action (`runAction`) calls |
| `beehub_request_duration_seconds` | histogram | `kind` | Their duration |
| `beehub_errors_total` | counter | `source` | Errors handed to the reporter (see the table above) |
| `beehub_error_reports_total` | counter | `source`, `event` | Reports delivered by the built-in `otel` adapter |
| `beehub_jobs_total` | counter | `type`, `outcome` (`done`, `failed`, `dead`) | Jobs run by this process |
| `beehub_job_duration_seconds` | histogram | `type` | Their duration |
| `beehub_db_query_duration_seconds` | histogram | | Every Prisma query (Prisma query events; only while `METRICS_TOKEN` is set) |
| `beehub_jobs` | gauge | `status` | Jobs in the queue, from the database |
| `beehub_jobs_oldest_due_seconds` | gauge | | How long the oldest due job has waited: queue lag, high when no worker runs |
| `beehub_scheduled_task_last_success_timestamp_seconds` | gauge | `task` | Last successful run of each scheduled task (0 when none in the 7-day `DONE` retention) |
| `beehub_scheduled_task_interval_seconds` | gauge | `task` | Each task's interval |
| `beehub_db_up` | gauge | | 1 when the endpoint could read the database |
| `beehub_csp_violations_total` | counter | `directive` (known CSP directives, else `other`), `disposition` (`enforce`, `report`) | Content Security Policy violations reported by browsers to `POST /api/csp-report`; each one is also logged as `csp.violation` with the blocked host and route pattern. Rate-limited reports are not counted |

Notes:

- In-process values are per instance and reset on restart: scrape every app instance (Prometheus `rate()` handles resets). The worker has no HTTP server, so its `beehub_jobs_total` is not scraped; use the database gauges, which cover every worker, for job alerts. Jobs run through `POST /api/cron/run-jobs` are counted by the instance that served the call.
- The database gauges are the same on every instance: aggregate them with `max`, not `sum`.
- Page renders are not timed here; with tracing on, Next.js's own spans time every route and render. Otherwise take page latency from the load balancer or reverse proxy.
- Labels are bounded (no paths or ids), so cardinality stays small.

Scrape configuration:

```yaml
scrape_configs:
  - job_name: beehub
    metrics_path: /api/metrics
    authorization: { type: Bearer, credentials_file: /etc/prometheus/beehub-metrics-token }
    static_configs:
      - targets: ["app-1:3000", "app-2:3000"]
```

## Dashboards

One dashboard, "BeeHub service", with these panels (PromQL):

| Panel | Query |
| --- | --- |
| Request rate by kind | `sum by (kind) (rate(beehub_requests_total[5m]))` |
| Server error ratio | `sum(rate(beehub_requests_total{outcome="server_error"}[5m])) / sum(rate(beehub_requests_total[5m]))` |
| p50 / p95 / p99 latency | `histogram_quantile(0.95, sum by (le, kind) (rate(beehub_request_duration_seconds_bucket[5m])))` (and 0.5, 0.99) |
| Unhandled errors by source | `sum by (source) (increase(beehub_errors_total[15m]))` |
| DB query p95 and rate | `histogram_quantile(0.95, sum by (le) (rate(beehub_db_query_duration_seconds_bucket[5m])))`, `sum(rate(beehub_db_query_duration_seconds_count[5m]))` |
| Queue by status | `max by (status) (beehub_jobs)` |
| Queue lag | `max(beehub_jobs_oldest_due_seconds)` |
| Scheduled task age | `time() - max by (task) (beehub_scheduled_task_last_success_timestamp_seconds)` |
| Health | `min(beehub_db_up)`, `up{job="beehub"}` |

Add the load balancer's per-route latency and status panels next to these.

## Alerts

Starting thresholds; tune them once real traffic is known.

```yaml
groups:
  - name: beehub
    rules:
      - alert: BeehubHighErrorRate
        expr: sum(rate(beehub_requests_total{outcome="server_error"}[5m])) / sum(rate(beehub_requests_total[5m])) > 0.02
        for: 10m
        labels: { severity: page }
        annotations: { summary: "More than 2% of route handler and action calls fail with a server error", runbook_url: "https://github.com/Pablokaer/BeeHub/blob/main/docs/ops/incident-response.md#first-hour-checklist" }
      - alert: BeehubUnhandledErrors
        expr: sum(increase(beehub_errors_total[10m])) > 10
        labels: { severity: ticket }
        annotations: { summary: "Unhandled errors are being reported; check the error tracker and logs (filter on requestId/jobId)", runbook_url: "https://github.com/Pablokaer/BeeHub/blob/main/docs/ops/incident-response.md#severity-levels" }
      - alert: BeehubSlowRequests
        expr: histogram_quantile(0.95, sum by (le) (rate(beehub_request_duration_seconds_bucket[5m]))) > 1
        for: 10m
        labels: { severity: ticket }
        annotations: { summary: "p95 latency of route handlers and actions is above 1 s", runbook_url: "https://github.com/Pablokaer/BeeHub/blob/main/docs/ops/incident-response.md#severity-levels" }
      - alert: BeehubSlowDatabase
        expr: histogram_quantile(0.95, sum by (le) (rate(beehub_db_query_duration_seconds_bucket[5m]))) > 0.25
        for: 10m
        labels: { severity: ticket }
        annotations: { summary: "p95 database query time is above 250 ms", runbook_url: "https://github.com/Pablokaer/BeeHub/blob/main/docs/ops/incident-response.md#severity-levels" }
      - alert: BeehubDeadJobs
        expr: delta(max(beehub_jobs{status="DEAD"})[15m:1m]) > 0
        labels: { severity: ticket }
        annotations: { summary: "Jobs ran out of attempts; see /moderation?tab=jobs", runbook_url: "https://github.com/Pablokaer/BeeHub/blob/main/docs/ops/incident-response.md#severity-levels" }
      - alert: BeehubQueueStalled
        expr: max(beehub_jobs_oldest_due_seconds) > 300
        for: 5m
        labels: { severity: page }
        annotations: { summary: "Due jobs have waited more than 5 minutes: is the worker (or the run-jobs cron) running?", runbook_url: "https://github.com/Pablokaer/BeeHub/blob/main/docs/ops/incident-response.md#first-hour-checklist" }
      - alert: BeehubScheduledTaskStale
        expr: (time() - max by (task) (beehub_scheduled_task_last_success_timestamp_seconds)) > 2 * max by (task) (beehub_scheduled_task_interval_seconds) + 600
        for: 15m
        labels: { severity: ticket }
        annotations: { summary: "Scheduled task {{ $labels.task }} has not succeeded for two intervals", runbook_url: "https://github.com/Pablokaer/BeeHub/blob/main/docs/ops/incident-response.md#severity-levels" }
      - alert: BeehubDown
        expr: up{job="beehub"} == 0 or min(beehub_db_up) == 0
        for: 2m
        labels: { severity: page }
        annotations: { summary: "The app is not scraped or cannot reach the database", runbook_url: "https://github.com/Pablokaer/BeeHub/blob/main/docs/ops/incident-response.md#first-hour-checklist" }
```

Every rule carries a `runbook_url` pointing at the [incident response runbook](ops/incident-response.md), which maps `page` alerts to SEV-2 and `ticket` alerts to SEV-3 and holds the first-hour checklist, escalation and communication plan; if you fork or self-host the docs, point the URLs at your copy.

`BeehubScheduledTaskStale` fires right after a first deployment for a daily task that has not run yet; silence it for the first day. Uptime monitoring of `/api/health` from outside the network complements `BeehubDown`.

## Tracing (OpenTelemetry)

Off by default. `register()` in `src/instrumentation.ts` starts [`@vercel/otel`](https://www.npmjs.com/package/@vercel/otel), the setup the Next.js OpenTelemetry guide recommends, only in the Node.js runtime and only when an OTLP endpoint is configured; the SDK is loaded with a dynamic import, so nothing of it runs when tracing is off. Next.js then emits spans for every request, route handler, render and `fetch`; outgoing `traceparent` headers are propagated.

| Variable | Purpose |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Collector base URL (e.g. `http://otel-collector:4318`). Setting it (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) turns tracing on |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` (default) or `http/json` |
| `OTEL_EXPORTER_OTLP_HEADERS` | Auth headers for a hosted backend, `key=value,key2=value2` |
| `OTEL_SERVICE_NAME` | Service name on the spans (default `beehub`) |
| `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` | Sampling, e.g. `parentbased_traceidratio` and `0.1` |
| `OTEL_SDK_DISABLED` | `true` turns tracing off even with an endpoint set |

Any OTLP backend works (an OpenTelemetry Collector in front of Tempo or Jaeger, Honeycomb, Grafana Cloud, Datadog). Metrics stay on `/api/metrics` (Prometheus); exporting them over OTLP as well would need `@opentelemetry/sdk-metrics` readers and is not set up. **Scrubbing.** Spans carry request URLs, including query strings: `/verify-email?token=...` and `/reset-password?token=...` hold single-use tokens. Configure the collector to strip query strings from URL attributes (e.g. a `transform` or `attributes` processor on `http.target`, `http.url`, `url.full`, `url.query`) before traces are stored. The worker does not start the SDK; its log lines have `jobId` instead.

## Left to the operator

- To trace, run an OTLP collector (with the query-string scrubbing above) or pick a hosted backend and set `OTEL_EXPORTER_OTLP_ENDPOINT` (and headers, sampler).
- Alert on `error.reported` log lines or `beehub_errors_total` (built-in adapter), or choose an error tracker (Sentry, Bugsnag, a self-hosted one): add its adapter as shown above, set `ERROR_REPORTER` and its DSN. Set `APP_RELEASE` to the build's git SHA.
- Run Prometheus (or a compatible agent: Grafana Agent, VictoriaMetrics, Datadog's OpenMetrics check), set `METRICS_TOKEN`, and keep `/api/metrics` off the public internet if possible (allow only the scraper at the reverse proxy).
- Import the dashboard and alert rules, and route alerts (`page` to on-call, `ticket` to the team's queue). Escalation beyond the first responder follows the [incident response runbook](ops/incident-response.md#roles).
- Ship stdout logs to a log store that can filter on JSON fields (`requestId`, `jobId`, `event`).
