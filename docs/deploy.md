# Deploy and rollback runbook

The pipeline in `.github/workflows/deploy.yml` is provider-agnostic. It builds the image, pushes it to GitHub Container Registry, runs database migrations, then tells your host to deploy. The hosting provider is a human decision (see the checklist); until the secrets exist the workflow only pushes the image and prints notices.

## Pipeline

Triggers: a successful **CI** run on a push to `main` (`workflow_run`), or a manual run (`workflow_dispatch`). Runs are serialised (`concurrency: deploy-production`) and use the `production` GitHub environment.

1. **image**: builds the `Dockerfile` and pushes `ghcr.io/<owner>/beehub:sha-<short>` (uses `GITHUB_TOKEN`, `packages: write`; the image is labelled with its source repository). The short sha is passed as the `GIT_SHA` build arg and becomes `APP_VERSION` in the image, which `/api/health/ready` returns as `version`. Manual runs only proceed from `main`.
2. **migrate**: runs `npx prisma migrate deploy` against `secrets.DATABASE_URL`. It **fails** when `DEPLOY_HOOK_URL` is set but `DATABASE_URL` is not, so a deploy never goes out unmigrated. Set the repository variable `MIGRATIONS=host` to skip it on purpose (see below). With neither secret set it only prints a notice.
3. **deploy**: only after migrate succeeded, moves `:latest` to the new `sha-` image (`docker buildx imagetools create`). Then POSTs `secrets.DEPLOY_HOOK_URL` (Render, Railway, Coolify and most PaaS offer deploy hooks; 30 second timeout; curl `--retry` can re-POST the hook, so hooks should be idempotent) or prints a notice when unset. Before the hook it records the `version` the site currently serves (the rollback target). When the hook ran and the `PUBLIC_URL` variable is set, the smoke check:
   - polls the readiness probe `${PUBLIC_URL}/api/health/ready` (database reachable, no unfinished migration) until it answers HTTP 200 **and** `"version"` equals the short sha this run deployed (30 attempts, about 10 minutes at most). The old instance also answers 200, so the status code alone would pass even if the host never rolled out the new image, or rolled it back;
   - then requests `/`, `/login` and `/terms` and expects HTTP 200 with a `Content-Security-Policy` (or `-Report-Only`) header;
   - on failure prints a rollback hint naming the previously served `sha-` tag and the command that moves `latest` back to it (see [Rollback](#rollback)).

   The smoke check is skipped when the hook was skipped.

The host must be configured to **pull** `ghcr.io/<owner>/beehub` (point it at a `sha-` tag or at `latest`). Some deploy hooks rebuild from git instead, which would bypass this image, so check how your host's hook behaves.

### Where migrations run

The runtime image is Next standalone and does not include the Prisma CLI.

- **Preferred: a host-side release or pre-deploy command** running `npx prisma migrate deploy` in a build that has the CLI (for example a `migrate` Dockerfile stage `FROM build`; `docker-compose.yml` already uses the `build` target for this). The database can stay private. Set the repository variable `MIGRATIONS=host` so the workflow skips its own migration.
- **Simple fallback: the workflow** runs `npm ci` + `prisma migrate deploy` on a GitHub runner using `secrets.DATABASE_URL`. This needs Postgres reachable from the public internet, because allow-listing GitHub runner IP ranges is impractical. Use TLS (`sslmode=require`), a strong password and a dedicated migration role, and accept that exposure.

## Secrets and variables

Set these under Settings > Environments > `production`.

| Name | Kind | Required | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | secret | for migrations | Production Postgres URL (`?sslmode=require` if the host needs TLS). Without it migrations are skipped. |
| `DEPLOY_HOOK_URL` | secret | for auto-deploy | URL the workflow POSTs to trigger the host. |
| `PUBLIC_URL` | variable | for smoke check | Public base URL, e.g. `https://beehub.example.com`. |
| `MIGRATIONS` | variable | optional | Set to `host` to skip the runner migration on purpose because the host runs `prisma migrate deploy` itself. Without it, a set `DEPLOY_HOOK_URL` requires `DATABASE_URL`. |

`GITHUB_TOKEN` is provided automatically. The GHCR package is private by default: either give the host a read token (a PAT with `read:packages`) or make the package public.

## Production environment variables (set on the host)

From `src/server/env.ts` and `.env.example`. With `NODE_ENV=production` the app and the worker **exit at start-up** on a missing or unsafe value; [PRODUCTION.md](PRODUCTION.md) lists every check.

| Variable | Notes |
| --- | --- |
| `DATABASE_URL` | Required. Same database that migrations target (the app role; migrations may use `MIGRATION_DATABASE_URL`). |
| `DATABASE_POOL_MAX` / `DATABASE_*_TIMEOUT_MS` | Pool size per process (default 10, 1 to 100) and connect, statement and idle-in-transaction timeouts. Keep (instances + workers) x pool size below the database's `max_connections`. |
| `APP_URL` | Required: public `https://` base URL used in emails and links. Plain `http://` is refused except on localhost. |
| `TRUSTED_PROXY_HOPS` | Required: number of proxies that append `X-Forwarded-For`, or `0`. |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Required with more than one instance; a stable 16, 24 or 32-byte base64 key (`openssl rand -base64 32`), passed at **build** time as the `server_actions_key` build secret. A placeholder or malformed key is refused. |
| `CRON_SECRET` | Bearer token for the cron endpoints (`POST /api/cron/run-jobs` for hosts without a worker). Empty disables them; when set, at least 32 characters and not a placeholder. |
| `EMAIL_WEBHOOK_SECRET` | Bearer token for `POST /api/webhooks/email-events`. Empty disables it; when set, at least 32 characters and not a placeholder. |
| `SMTP_URL` | Required, for example `smtp://user:pass@host:587`, unless `MAIL_TRANSPORT=log` (test environments only). |
| `MAIL_FROM` | Required: a real sender on your verified domain, for example `BeeHub <no-reply@your-domain>`; example and local domains are refused. |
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

`NODE_ENV=production`, `PORT=3000`, `HOSTNAME=0.0.0.0` and `APP_VERSION` (the build's git sha, from the `GIT_SHA` build arg; not a secret, and only a hex sha is ever echoed) are set by the image. Do not set `SCRYPT_FAST` or `JOBS_INLINE` in production.

## First-time setup

1. Create the Postgres database (managed Postgres recommended) and note the connection URL.
2. Create the app service from `ghcr.io/<owner>/beehub:latest` (or a `sha-` tag): port 3000, health check path `/api/health/ready` (readiness: routes traffic only once the database is reachable and migrations are applied; if the host also has a separate liveness or restart probe, point it at `/api/health/live`, which never touches the database, so a database outage does not restart the container), the env vars above and a volume at `/app/storage`.
3. DNS: point your domain at the host (CNAME to the provider's hostname, or an A record to the server IP).
4. TLS: terminate HTTPS at the host (managed certificates on most PaaS) or at a reverse proxy (Caddy, nginx, Traefik with Let's Encrypt). Set `APP_URL` to the final `https://` URL.
5. Backups: follow the [backup and restore runbook](ops/backup-restore-runbook.md). Enable automated daily backups with point-in-time recovery on the managed Postgres (14-day window proposed, 7 days at least), schedule `scripts/db/backup.sh` to off-site storage, back up the uploads volume, and run the restore drill before launch.
6. Add the secrets and variable above, then run the **Deploy** workflow manually (Actions > Deploy > Run workflow) and confirm the smoke check passes.

## Rollback

1. Disable auto-deploy: disable the Deploy workflow (Actions > Deploy > Disable workflow) or remove `DEPLOY_HOOK_URL`. Otherwise a new merge, a re-run of the workflow or a restart that pulls `latest` undoes the rollback.
2. Find the previous good tag: a failed smoke check prints it (`Rollback hint: the site served sha-<short> before this deploy`); otherwise use the package list (`sha-<short>`; `latest` moves on every deploy). Move `latest` back to it (`docker buildx imagetools create --tag ghcr.io/<owner>/beehub:latest ghcr.io/<owner>/beehub:sha-<short>`), so a restart that pulls `latest` does not bring the bad build back.
3. Pin the host to that tag (`ghcr.io/<owner>/beehub:sha-<short>`) and restart.
4. Confirm `/api/health/ready` returns 200 with `"version":"<short>"` of the tag you pinned. Re-enable auto-deploy only once a fix is merged.

**Migrations are forward-only.** `prisma migrate deploy` never reverts anything, so rolling back the image does not roll back the schema. Write migrations to be backward compatible (add nullable columns or new tables first, remove old ones in a later release), so the previous image keeps working against the newer schema. If a migration itself is bad, fix forward with a new migration, or as a last resort restore the database from backup into a new instance ([procedure A of the backup runbook](ops/backup-restore-runbook.md#a-point-in-time-recovery-data-loss-or-corruption-in-production); this loses data written since the restore point).

## Human checklist

- [ ] Choose the hosting provider and record the decision in `docs/ARCHITECTURE.md`.
- [ ] Provision Postgres with backups and PITR, and run the first restore drill ([backup runbook](ops/backup-restore-runbook.md)).
- [ ] Create the app service, volume, env vars and health check.
- [ ] Register the domain, configure DNS and confirm HTTPS.
- [ ] Create the `production` environment in GitHub (optionally with required reviewers for one-click promotion) and add `DATABASE_URL`, `DEPLOY_HOOK_URL` and `PUBLIC_URL`.
- [ ] Restrict the `production` environment's deployment branches to `main`.
- [ ] Decide where migrations run (host release command with `MIGRATIONS=host`, or the runner fallback).
- [ ] Make the GHCR package readable by the host (read token or public).
- [ ] Configure SMTP and run the worker (or schedule `POST /api/cron/run-jobs`).
- [ ] Run the Deploy workflow once manually and verify the smoke check.
- [ ] Staging: the issue also asks for a staging environment; repeat this setup with a second environment and domain. It is not automated yet.
