# Deploy and rollback runbook

The pipeline in `.github/workflows/deploy.yml` is provider-agnostic. It builds the release images, pushes them to GitHub Container Registry, then migrates and deploys them to **staging**, checks staging, and after a manual approval migrates and deploys the same images to **production**. The chosen target is a **VPS running Docker Compose** (provider still open): the full setup, from a fresh Ubuntu server to backups and rollback, is in [deploy/vps.md](deploy/vps.md). A PaaS deploy hook is still supported. Until the secrets exist the workflow only pushes the images and prints notices.

## Pipeline

Triggers: a successful **CI** run on a push to `main` (`workflow_run`), or a manual run (`workflow_dispatch`).

```
CI -> image -> staging: migrate + deploy + smoke + noindex check -> approval -> production: migrate + deploy + smoke
```

Builds are serialised (`concurrency: deploy-image`), so releases reach staging in commit order. Each environment's release is one job of the reusable workflow `.github/workflows/deploy-environment.yml`, called twice by `deploy.yml`: with `environment: staging`, then with `environment: production`. The job reads that [GitHub environment](#environments-staging-and-production)'s own secrets and variables, and releases of one environment are serialised (`concurrency: deploy-<environment>`). A production release waiting for approval does not hold back the next staging deploy; a newer pending release replaces an older one that was never approved.

1. **image**: builds three images from the `Dockerfile` and pushes them with the same tag `sha-<short>` (uses `GITHUB_TOKEN`, `packages: write`; each image is labelled with its source repository, which links the GHCR package to it), then scans each with Trivy (report-only). The short sha is passed to the web image as the `GIT_SHA` build arg and becomes `APP_VERSION`, which `/api/health/ready` returns as `version`. Manual runs only proceed from `main`.
2. **staging**, then **production** (`deploy-environment.yml`, one job each; production starts only when staging succeeded, and waits for the approval of a `production` reviewer). Each job runs the steps below with its own environment's settings:
   - **migrate**: runs the migrate image the image job pushed (`docker run ghcr.io/<owner>/beehub-migrate:sha-<short>`, which runs `prisma migrate deploy`) with `secrets.MIGRATION_DATABASE_URL`, falling back to `secrets.DATABASE_URL` (with a warning, because with the [role split](../README.md#database-connections-roles-and-shutdown) that is the app role, which cannot run DDL). It **fails** when `DEPLOY_HOOK_URL` is set but neither database secret is, so a deploy never goes out unmigrated. Set the repository variable `MIGRATIONS=host` to skip it on purpose (see below). With no secret set it only prints a notice.
   - **deploy**: first records the `version` the environment currently serves (the rollback target). With the `VPS_HOST` secret set, uploads this commit's `deploy/`, `scripts/` and `prisma/migrations` to the server and runs `scripts/deploy/deploy.sh sha-<short>` over SSH (pull, migrate on the server, `up --wait`, readiness and version check, automatic rollback to the previous tag on failure; [deploy/vps.md](deploy/vps.md#8-automatic-deploys-from-github)); the step fails, and nothing below runs, if that deploy fails. Then, only after migrate succeeded, moves the environment's channel tag of all three images to the new `sha-` tag (`docker buildx imagetools create`): `:staging` after staging, `:latest` after production. Then POSTs `secrets.DEPLOY_HOOK_URL` (Render, Railway, Coolify and most PaaS offer deploy hooks; 30 second timeout; curl `--retry` can re-POST the hook, so hooks should be idempotent) or prints a notice when unset.
   - **smoke check** (both environments): when the VPS deploy or the hook ran and the environment's `PUBLIC_URL` variable is set, end to end through DNS, TLS and Caddy, after `deploy.sh` already checked inside the server:
     - polls the readiness probe `${PUBLIC_URL}/api/health/ready` (database reachable, no unfinished migration) until it answers HTTP 200 **and** `"version"` equals the short sha this run deployed (30 attempts, about 10 minutes at most). The old instance also answers 200, so the status code alone would pass even if the host never rolled out the new image, or rolled it back;
     - then requests `/`, `/login` and `/terms` and expects HTTP 200 with a `Content-Security-Policy` (or `-Report-Only`) header;
     - on failure prints a rollback hint: after a VPS deploy, `deploy.sh --rollback` on the server; otherwise the previously served `sha-` tag and the command that moves the channel tag (`staging` or `latest`) back to it (see [Rollback](#rollback)). A failed staging smoke check stops the pipeline before production.

     The smoke check is skipped when neither the VPS deploy nor the hook ran.
   - **noindex check** (staging only): `${PUBLIC_URL}/robots.txt` must answer `Disallow: /` with `X-Robots-Tag: noindex` ([staging](#staging)). A failure stops the pipeline before production.

An environment without any deploy secret only prints notices and succeeds, so production still deploys while staging is not set up yet (the noindex check runs only after a real staging deploy).

### Release images

Every release publishes three images with the same `sha-<short>` tag. All run as the unprivileged `app` user (uid 1001) with production dependencies only. Pin all three to the same tag: the worker and the web server share the job payloads and the schema the migrate image applied.

| Image | Dockerfile target | Runs | Notes |
| --- | --- | --- | --- |
| `ghcr.io/<owner>/beehub` | `runner` (default) | `node server.js`, the Next.js standalone server on port 3000 | Health check on `/api/health/live`. Mount the uploads volume at `/app/storage` with `STORAGE_DRIVER=local`. |
| `ghcr.io/<owner>/beehub-worker` | `worker` | the background job worker and scheduler (`scripts/worker.ts`, bundled to `dist/worker.cjs`; also ships the operator commands `dist/admin-bootstrap.cjs`, `dist/sign-out-everyone.cjs` and `dist/reencrypt-two-factor.cjs`, see [vps.md](deploy/vps.md#operator-commands-in-the-worker-image)) | Same environment as the web server. Health check: the job loop touches `/tmp/worker-heartbeat` on every iteration; unhealthy after 5 minutes without one. Mount the same uploads volume at `/app/storage` (purge and account-deletion jobs delete files). Give it a 30 s stop grace period. Run one or more. |
| `ghcr.io/<owner>/beehub-migrate` | `migrate` | `prisma migrate deploy`, then exits | Needs only `MIGRATION_DATABASE_URL` (the migration role; falls back to `DATABASE_URL`). Contains the Prisma CLI, the schema and the migrations, no application code. Run it before starting the new web and worker containers, and stop the release if it fails. |

The production Compose file is [`deploy/docker-compose.prod.yml`](../deploy/docker-compose.prod.yml); in short it pins them like this (sketch; the `x-app-env` anchor holds the shared environment, see [Production environment variables](#production-environment-variables-set-on-the-host)):

```yaml
services:
  migrate:
    image: ghcr.io/<owner>/beehub-migrate:sha-<short>
    environment:
      MIGRATION_DATABASE_URL: ${MIGRATION_DATABASE_URL}
    restart: "no"
  web:
    image: ghcr.io/<owner>/beehub:sha-<short>
    environment: *app-env
    volumes: [uploads:/app/storage]
    depends_on: { migrate: { condition: service_completed_successfully } }
  worker:
    image: ghcr.io/<owner>/beehub-worker:sha-<short>
    environment: *app-env
    volumes: [uploads:/app/storage]
    stop_grace_period: 30s
    depends_on: { migrate: { condition: service_completed_successfully } }
```

The local `docker-compose.yml` builds the same three targets, so `docker compose up --build` exercises the shipped artifacts. CI (`worker-image` job in `ci.yml`) builds the worker and migrate images on every pull request, migrates a throwaway Postgres with the migrate image, and checks that the worker image starts (`worker.started`), reports healthy and stops cleanly on SIGTERM. Its `image-smoke` job (`Production image smoke`) builds the web image, starts it against a migrated throwaway Postgres in production mode, checks that `/api/health/ready` reports the commit as its version, and runs the Playwright smoke spec (`tests/smoke`) against the container.

The host must be configured to **pull** these images (point it at a `sha-` tag or at `latest`). Some deploy hooks rebuild from git instead, which would bypass them, so check how your host's hook behaves.

### Where migrations run

- **VPS (the chosen target):** `deploy.sh` runs the release's migrate image on the server before starting the new containers. Setting `VPS_HOST` makes the workflow skip its own migration, like `MIGRATIONS=host`, so no database secret belongs in GitHub.
- **Preferred elsewhere: on the host**, running the migrate image of the release (`docker run --rm -e MIGRATION_DATABASE_URL ghcr.io/<owner>/beehub-migrate:sha-<short>`, or a one-off Compose service as above) before the new web and worker containers start. The database can stay private. Set the repository variable `MIGRATIONS=host` so the workflow skips its own migration.
- **Simple fallback: the workflow** runs the same migrate image on a GitHub runner using `secrets.MIGRATION_DATABASE_URL` (or `secrets.DATABASE_URL`). This needs Postgres reachable from the public internet, because allow-listing GitHub runner IP ranges is impractical. Use TLS (`sslmode=require`), a strong password and a dedicated migration role, and accept that exposure.

## Environments: staging and production

Two GitHub environments (Settings > Environments), each with its **own** values of the secrets and variables below: staging never holds a production secret, and the other way round.

| Environment | Deploys | Protection (human setting) |
| --- | --- | --- |
| `staging` | automatically, every green commit on `main` | Deployment branches: `main` only. No reviewers. |
| `production` | the same images, after staging succeeded and a reviewer approved | Deployment branches: `main` only. **Required reviewers** (the approval gate), and optionally "Prevent self-review". |

A manual run (Actions > Deploy > Run workflow, from `main`) goes through both too. Rejecting the production approval leaves production on its current release; the next merge offers the newer release.

## Secrets and variables

Set these under Settings > Environments > `staging` and again, with production values, under `production`.

| Name | Kind | Required | Purpose |
| --- | --- | --- | --- |
| `MIGRATION_DATABASE_URL` | secret | for runner migrations | Postgres URL of the migration role, which owns the schema (`?sslmode=require` if the host needs TLS). Used by the runner migration in preference to `DATABASE_URL`. |
| `DATABASE_URL` | secret | fallback | Production Postgres URL of the app role. The runner migration uses it only when `MIGRATION_DATABASE_URL` is unset, which works only if this role may change the schema. Without either secret, migrations are skipped. |
| `DEPLOY_HOOK_URL` | secret | for auto-deploy | URL the workflow POSTs to trigger the host. |
| `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` | secrets | for the VPS deploy | Server address, the `deploy` user, a private key made only for the workflow, and the server's verified host key line. `VPS_HOST` turns the SSH deploy on (and the runner migration off); the others are then required. See [deploy/vps.md](deploy/vps.md#8-automatic-deploys-from-github). |
| `VPS_PORT`, `VPS_DEPLOY_DIR` | variables | optional | SSH port (default 22) and deploy directory on the server (default `/opt/beehub`). |
| `PUBLIC_URL` | variable | for smoke check | Public base URL of that environment, e.g. `https://beehub.example.com` or `https://staging.beehub.example.com`. Also shown as the environment's URL in GitHub. |
| `MIGRATIONS` | variable | optional | Set to `host` to skip the runner migration on purpose because the host runs `prisma migrate deploy` itself. Without it, a set `DEPLOY_HOOK_URL` requires `MIGRATION_DATABASE_URL` or `DATABASE_URL`. |

`GITHUB_TOKEN` is provided automatically. The GHCR packages (`beehub`, `beehub-worker`, `beehub-migrate`) are private by default: either give the host a read token (a PAT with `read:packages`, which covers all three) or make the packages public.

## Production environment variables (set on the host)

From `src/server/env.ts` and `.env.example`. With `NODE_ENV=production` the app and the worker **exit at start-up** on a missing or unsafe value; [PRODUCTION.md](PRODUCTION.md) lists every check.

| Variable | Notes |
| --- | --- |
| `DATABASE_URL` | Required. Same database that migrations target (the app role; migrations may use `MIGRATION_DATABASE_URL`). |
| `DATABASE_POOL_MAX` / `DATABASE_*_TIMEOUT_MS` | Pool size per process (default 10, 1 to 100) and connect, statement and idle-in-transaction timeouts. Keep (instances + workers) x pool size below the database's `max_connections`. |
| `APP_URL` | Required: public `https://` base URL used in emails and links. Plain `http://` is refused except on localhost. |
| `SITE_INDEXABLE` | Optional (default `true`; only `true` or `false`). Set `false` on staging and preview environments so search engines never index them (`robots.txt` disallows everything, empty sitemap, `X-Robots-Tag: noindex`). |
| `TRUSTED_PROXY_HOPS` | Required: number of proxies that append `X-Forwarded-For`, or `0`. |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Required with more than one instance; a stable 16, 24 or 32-byte base64 key (`openssl rand -base64 32`), passed at **build** time as the `server_actions_key` build secret. A placeholder or malformed key is refused. |
| `CRON_SECRET` | Bearer token for the cron endpoints (`POST /api/cron/run-jobs` for hosts without a worker). Empty disables them; when set, at least 32 characters and not a placeholder. |
| `EMAIL_WEBHOOK_SECRET` | Bearer token for `POST /api/webhooks/email-events` and basic-auth password for `/api/webhooks/email-events/postmark`. Empty disables them; when set, at least 32 characters and not a placeholder. |
| `EMAIL_WEBHOOK_SIGNING_SECRET` | Provider signing secret (`whsec_...`) for `POST /api/webhooks/email-events/resend`. Empty disables it; a malformed value stops start-up. |
| `SMTP_URL` | Required, for example `smtp://user:pass@host:587`, unless `MAIL_TRANSPORT=log` (test environments only). |
| `SUPPORT_EMAIL` | Required unless `MAIL_TRANSPORT=log`: a monitored address shown on `/contact` and in emails. Optional `ABUSE_EMAIL`, `PRIVACY_EMAIL`, `SECURITY_EMAIL` fall back to it. |
| `MAIL_FROM` | Required: a real sender on your verified domain, for example `BeeHub <no-reply@your-domain>`; example and local domains are refused. |
| `SUPPORT_EMAIL` | Required unless `MAIL_TRANSPORT=log`: a real mailbox members can write to (`Reply-To` of every email, "contact support" in emails and pages). |
| `UNSUBSCRIBE_SECRET` | Required unless `MAIL_TRANSPORT=log`: at least 32 characters (`openssl rand -base64 32`), not a placeholder. Signs the one-click unsubscribe links of notification digests; rotating it breaks links already sent. |
| `MAIL_STORE_BODIES` | Leave unset: production refuses to start with it. |
| `REQUIRE_EMAIL_VERIFICATION` | Default `true`; keep it on. |
| `SESSION_TTL_DAYS` | Default 30. |
| `ACCOUNT_DELETION_GRACE_DAYS` | Days a deleted account stays restorable before it is erased; default 14, 1 to 30 (checked in every environment). |
| `STORAGE_DRIVER` | `local` (default) or `s3`. With `s3`, set `S3_BUCKET` and `S3_REGION` (plus `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` and the `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` pair as needed: both or neither, and the secret key must not be a placeholder such as `minioadmin`); see [Media storage](../README.md#media-storage). Use `s3` with more than one instance. |
| `UPLOAD_DIR` | Used by the `local` driver. Default `/app/storage/uploads` in the image. Mount a persistent volume at `/app/storage`, otherwise uploads are lost on redeploy. |
| `UPLOAD_MAX_MB` | Default 5, max 20. |
| `UPLOAD_QUOTA_MB` | Image storage per member, default 200; `0` disables it. |
| `CSP_REPORT_ONLY` | `true` for the first deploy's staged CSP rollout, then `false` or unset to enforce. Any other value is refused. |
| `LOG_LEVEL` | `debug`, `info` (default), `warn`, `error`. |
| `METRICS_TOKEN` | Bearer token for `GET /api/metrics`. Empty disables it; when set, at least 32 characters and not a placeholder. See [OBSERVABILITY.md](OBSERVABILITY.md). |
| `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_*` | Optional OpenTelemetry tracing; off while the endpoint is empty. |
| `ERROR_REPORTER` | Error reporter for the app and the worker: `otel` (default: `error.reported` log line, span exception, `beehub_error_reports_total`) or `none`. A vendor tracker is added as another name; see [OBSERVABILITY.md](OBSERVABILITY.md#plugging-in-an-error-tracker). |
| `APP_RELEASE` | Optional build id (e.g. the git SHA) attached to every error report as `release`. |

`NODE_ENV=production`, `PORT=3000`, `HOSTNAME=0.0.0.0` and `APP_VERSION` (the build's git sha, from the `GIT_SHA` build arg; not a secret, and only a hex sha is ever echoed) are set by the image. Do not set `SCRYPT_FAST` or `JOBS_INLINE` in production.

## First-time setup

1. Create the Postgres database (managed Postgres recommended) and note the connection URL.
2. Create the app service from `ghcr.io/<owner>/beehub:latest` (or a `sha-` tag): port 3000, health check path `/api/health/ready` (readiness: routes traffic only once the database is reachable and migrations are applied; if the host also has a separate liveness or restart probe, point it at `/api/health/live`, which never touches the database, so a database outage does not restart the container), the env vars above and a volume at `/app/storage`.
3. DNS: point your domain at the host (CNAME to the provider's hostname, or an A record to the server IP).
4. TLS: terminate HTTPS at the host (managed certificates on most PaaS) or at a reverse proxy (Caddy, nginx, Traefik with Let's Encrypt). Set `APP_URL` to the final `https://` URL.
5. Backups: follow the [backup and restore runbook](ops/backup-restore-runbook.md). Enable automated daily backups with point-in-time recovery on the managed Postgres (14-day window proposed, 7 days at least), schedule `scripts/db/backup.sh` to off-site storage, back up the uploads volume, and run the restore drill before launch.
6. Add the secrets and variable above, then run the **Deploy** workflow manually (Actions > Deploy > Run workflow) and confirm the smoke check passes.
7. First admin: sign up on the site and verify the address, then run the admin bootstrap once from the deployed **worker** image, which ships it bundled as `dist/admin-bootstrap.cjs` (the image has no sources or `tsx`, so `npm run admin:bootstrap` works only in a development checkout), with the app's environment and `DATABASE_URL` (the app role), e.g. `docker run --rm --env-file <app env file> ghcr.io/<owner>/beehub-worker:sha-<short> node --conditions=react-server dist/admin-bootstrap.cjs you@example.com` (on the VPS stack: [vps.md, Create the first admin](deploy/vps.md#9-create-the-first-admin)). It refuses once any admin exists; further staff are appointed on `/moderation/staff` ([PRODUCTION.md](PRODUCTION.md) step 11). Never run `db:seed` here.

## Staging

Staging runs every release, migration included, before production: the **same images** (the `sha-` tag production will get), a **separate database**, a **separate domain** and a **mail sandbox**. On the chosen VPS host it is a second copy of the Compose stack on its own small server, set up like production with [`deploy/.env.staging.example`](../deploy/.env.staging.example) as its `.env.production`: see [deploy/vps.md, Staging](deploy/vps.md#staging). What sets it apart:

- `SITE_INDEXABLE=false`: Caddy sends `X-Robots-Tag: noindex, nofollow` on every response and answers `/robots.txt` with `Disallow: /`, whatever the image does; the app reads the same switch for its own `robots.txt`, sitemap and header (#180). The staging release checks it after every deploy. Both layers on purpose: Caddy's rule holds even if a release ships a broken or older app, and the app's holds where there is no Caddy (a PaaS or preview deployment) and also empties `sitemap.xml`, which Caddy cannot know about. They read the same value the same way (unset or empty is `true`, only the literal `false` turns indexing off, any other value stops the app at startup), so they never disagree.
- `COMPOSE_PROFILES=db,mailsandbox`: a bundled, disposable Postgres, and the Mailpit sandbox (`SMTP_URL=smtp://mailpit:1025`) that catches every e-mail, so staging never mails a real person. Its inbox is reachable only through an SSH tunnel.
- Its own `APP_URL`/`DOMAIN`, its own secrets (`TWO_FACTOR_ENCRYPTION_KEY` and the rest; never copy production's) and its own GitHub `staging` environment secrets (`VPS_*`, `PUBLIC_URL`).
- `ALLOWED_ORIGINS` (comma-separated `https` origins) for preview deployments that post to staging, if any.
- Never load a production database dump into staging: it would put real people's data on a less protected server. Seed test accounts instead.

## Rollback

1. Disable auto-deploy: disable the Deploy workflow (Actions > Deploy > Disable workflow) or remove `DEPLOY_HOOK_URL`, and reject any pending production approval. Otherwise an approved release, a re-run of the workflow or a restart that pulls `latest` undoes the rollback.
2. Find the previous good tag: a failed smoke check prints it (`Rollback hint: production served sha-<short> before this deploy`); otherwise use the package list (`sha-<short>`; `latest` moves on every deploy). Move `latest` of the three images back to it (`docker buildx imagetools create --tag ghcr.io/<owner>/beehub:latest ghcr.io/<owner>/beehub:sha-<short>`, and the same for `beehub-worker` and `beehub-migrate`), so a restart that pulls `latest` does not bring the bad build back. On the VPS, `scripts/deploy/deploy.sh --rollback` returns to the previously deployed tag ([deploy/vps.md](deploy/vps.md)).
3. Pin the host to that tag for the web and worker images (`ghcr.io/<owner>/beehub:sha-<short>` and `ghcr.io/<owner>/beehub-worker:sha-<short>`) and restart. Do not run the older migrate image: migrations are forward-only (below).
4. Confirm `/api/health/ready` returns 200 with `"version":"<short>"` of the tag you pinned. Re-enable auto-deploy only once a fix is merged.

**Migrations are forward-only.** `prisma migrate deploy` never reverts anything, so rolling back the image does not roll back the schema. Write migrations to be backward compatible (add nullable columns or new tables first, remove old ones in a later release), so the previous image keeps working against the newer schema. If a migration itself is bad, fix forward with a new migration, or as a last resort restore the database from backup into a new instance ([procedure A of the backup runbook](ops/backup-restore-runbook.md#a-point-in-time-recovery-data-loss-or-corruption-in-production); this loses data written since the restore point).

### Expand and contract

Migrations run while the previous image is still serving, so change the schema in steps, each shipped as its own release:

1. **Expand.** Add what the new code needs without breaking the old code: new tables, nullable columns or columns with a default, new indexes. Backfill in the same or a later migration, or in a job.
2. **Migrate the code.** Ship code that reads the new shape (and writes both shapes when the old release still needs the old one).
3. **Contract.** Once no running release uses the old shape, drop or rename it in a later migration.

For example, renaming `User.bio` to `about`: release 1 adds `about` and copies `bio` into it, and the code writes both; release 2 reads and writes only `about`; release 3 drops `bio` (with the marker below, since release 2 no longer uses it).

### Migration guard

The **Migration guard** job in `ci.yml` runs `node scripts/ci/check-migrations.mjs`. It checks only the migration folders that are new compared with `origin/main` (from the merge base), so migrations already on `main` never fail it. It fails the build on:

- an edited, renamed or deleted migration that is already on `main` (fix forward with a new one);
- a new folder not named `<14-digit timestamp>_<snake_case_name>`, or without `migration.sql`;
- a destructive statement: `DROP TABLE`, `DROP COLUMN`, `DROP TYPE` / `VIEW` / `FUNCTION` / `SCHEMA` / `SEQUENCE` / `DOMAIN`, `TRUNCATE`, renaming a table, column, type, enum value, view, function or schema, `SET NOT NULL` without a default for that column in the same migration, or `ADD COLUMN ... NOT NULL` without a default on an existing table.

It warns, without failing, about `CREATE INDEX` without `CONCURRENTLY` on an existing table (it blocks writes to the table while it builds; on a large table give a `CREATE INDEX CONCURRENTLY` its own migration, because Postgres refuses `CONCURRENTLY` inside the transaction a multi-statement migration runs in), `ALTER COLUMN ... TYPE`, and a new folder that sorts before the newest migration on `main`.

When a destructive statement is the contract step of an expand/contract change and the previous release no longer uses the object, add this line to the migration:

```sql
-- allow-destructive: "bio" is unused since the release that moved to "about" (#123)
```

The reason is required, and the reviewer approves it with the pull request: the guard reports every allowed statement as a notice so it stays visible. The marker covers only destructive statements, not edits to migrations on `main`. Run the guard locally with `node scripts/ci/check-migrations.mjs` (after `git fetch origin main`), or `--all` to report on every migration.

## Human checklist

- [x] Choose the hosting model: a VPS with Docker Compose, recorded in `docs/ARCHITECTURE.md` (issue #168).
- [ ] Choose the VPS provider and region, then follow [deploy/vps.md](deploy/vps.md) (provisioning, DNS, first deploy, backups, restore drill).
- [ ] Provision Postgres with backups and PITR, and run the first restore drill ([backup runbook](ops/backup-restore-runbook.md)).
- [ ] Create the app service, volume, env vars and health check.
- [ ] Register the domain, configure DNS and confirm HTTPS.
- [ ] Create the `staging` and `production` environments in GitHub, restrict both to the `main` branch, and add **required reviewers** to `production` (the approval gate). Add each environment's own secrets and variables ([table above](#secrets-and-variables)).
- [ ] Decide where migrations run (the migrate image on the host with `MIGRATIONS=host`, or the runner fallback).
- [ ] When branch protection is set up, make the **Migration guard** CI check required, so a destructive migration cannot merge without a reviewed `allow-destructive` marker.
- [ ] Make the three GHCR packages readable by the host (read token or public).
- [ ] Configure SMTP and run the worker image (or schedule `POST /api/cron/run-jobs`).
- [ ] Run the Deploy workflow once manually and verify the smoke check.
- [ ] Vulnerability disclosure: enable GitHub private vulnerability reporting (Settings → Code security), create the security mailbox and replace `security@<your-domain>` in [SECURITY.md](../SECURITY.md), add it as a `Contact: mailto:` line in `public/.well-known/security.txt`, and renew that file's `Expires` before it passes (a unit test fails once it has).
- [ ] Create the first admin with `dist/admin-bootstrap.cjs` from the worker image (step 7) and enrol its two-factor authentication.
- [ ] Staging: provision the small staging server and its domain from [deploy/vps.md, Staging](deploy/vps.md#staging), fill the `staging` environment's secrets, and confirm the first staging release passes its smoke and noindex checks.
