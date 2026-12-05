# Production configuration

What a production deployment must set, what the app checks when it starts, and a checklist for the first deploy. Each variable is described in [`.env.example`](../.env.example) and in the README's [Environment variables](../README.md#environment-variables).

## Start-up validation

With `NODE_ENV=production` (the Docker image sets it), the app server and the worker validate the environment when they start (`src/instrumentation.ts`; the worker on import of the database client) and **exit with an error** naming the first problem. The checks live in `parseEnv` (`src/server/env.ts`) and `src/server/env-secrets.ts`, and are skipped during `next build`, so the image builds without deployment secrets.

| Check | Rule |
| --- | --- |
| `APP_URL` | Must be `https://`. Plain `http://` is accepted only for `localhost`, `127.0.0.1` and `[::1]` (the local Compose stack and the e2e suite). Session cookies are `Secure` in production and links in emails must not travel in clear. |
| `ALLOWED_ORIGINS` | Optional extra origins for the CSRF origin check (preview deployments). Each must be `https://`, with the same loopback exception as `APP_URL`. |
| `CRON_SECRET`, `EMAIL_WEBHOOK_SECRET`, `METRICS_TOKEN` | Optional: empty disables the endpoint. When set: at least 32 characters, and not a placeholder (`change-me`, `your-...`, `example`, `secret`, a repeated character, ...). |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Optional. When set: base64 for a 16, 24 or 32-byte AES key, not a placeholder. |
| `TWO_FACTOR_ENCRYPTION_KEY` | **Required.** 32 bytes as base64 or 64 hex characters (`openssl rand -base64 32`), not a placeholder: a repeated value or base64 of readable text is refused. Keep it stable: changing it makes existing two-factor enrolments unreadable. |
| `SMTP_URL`, `MAIL_FROM` | Required unless `MAIL_TRANSPORT=log`. `MAIL_FROM` must be a real address, not `example.com`, `*.local`, `*.test`, ... See [Production email](../README.md#production-email). |
| `TRUSTED_PROXY_HOPS` | Must be set explicitly (`0` when no proxy appends `X-Forwarded-For`). |
| `MAIL_STORE_BODIES` | Must not be on: it stores live verification and reset links in the outbox (local development only). |
| `STORAGE_DRIVER=s3` | Needs `S3_BUCKET` and `S3_REGION`; `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` both set or both empty (the AWS SDK default credential chain). |
| `S3_SECRET_ACCESS_KEY` | When set: not a placeholder (`minioadmin`, `your-...`, an example key, ...). No length rule, because providers issue keys of different lengths. |
| `CSP_REPORT_ONLY` | `true`, `false` or empty. Anything else is refused, because only `true` switches to report-only and a typo would silently change the policy mode. `true` is allowed for the staged rollout. |
| `DATABASE_URL` | Always required. |
| `DATABASE_POOL_MAX`, `DATABASE_*_TIMEOUT_MS` | Checked in every environment: pool size 1 to 100, timeouts whole milliseconds (0 leaves the server default). |

Generate every secret with `openssl rand -base64 32` (44 characters). New secrets should reuse `secretProblem()` from `src/server/env-secrets.ts`.

## Where secrets live

- **Never** in `docker-compose.yml`, the Dockerfile or the repository. `.env` is git-ignored.
- **Docker Compose** reads `${CRON_SECRET}`, `${EMAIL_WEBHOOK_SECRET}`, `${TWO_FACTOR_ENCRYPTION_KEY}` and `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` from the shell or from a `.env` file next to `docker-compose.yml`. All are optional for the local stack, except `TWO_FACTOR_ENCRYPTION_KEY`, which Compose requires (generate one and keep it in `.env`).
- **VPS with Docker Compose** (the chosen target): git-ignored `deploy/.env.production` (app), `deploy/.env.migrate` (migration role) and `deploy/.env.postgres` (bundled Postgres) on the server, mode 600, created from the committed `*.example` files; see [deploy/vps.md](deploy/vps.md#5-configure-the-environment).
- **Real hosts** (Kubernetes, ECS, Fly, Render, ...): use the platform's secret store and expose the values as environment variables to both the app and the worker, which share one environment.
- **`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`** is read by `next build` and embedded in the build output, so it belongs to the **image build**, not only to the runtime. The Dockerfile takes it as an optional BuildKit secret (`id=server_actions_key`), which keeps it out of the image history:

  ```bash
  NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=$(openssl rand -base64 32) \
    docker build --secret id=server_actions_key,env=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY -t beehub .
  ```

  Compose passes it the same way (`secrets: server_actions_key` in `docker-compose.yml`). Without it each build generates its own key, which is fine for a single image; every instance serving the app must run the **same** image (or images built with the same key), or Server Actions fail with "Failed to find Server Action". Treat the built image as containing the key. At runtime, a `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` in the environment **overrides** the key embedded at build time, which is why the start-up check also validates the runtime value: a placeholder set there would replace a good build key.

## Deployment checklist

Steps marked **(human)** need an operator with access to the provider or the host.

1. **(human)** Provision PostgreSQL 16 and set `DATABASE_URL`. Run the release's migrate image (`ghcr.io/<owner>/beehub-migrate:sha-<short>`, which runs `prisma migrate deploy` as `MIGRATION_DATABASE_URL`) before each release; the Compose `migrate` service does it locally ([docs/deploy.md](deploy.md#release-images)).
2. **(human)** Choose the public hostname, terminate TLS in front of the app, and set `APP_URL=https://<hostname>`.
3. Set `TRUSTED_PROXY_HOPS` to the number of proxies that append `X-Forwarded-For` (load balancer, CDN, nginx), or `0`.
4. **(human)** Configure email: provider, verified domain, SPF/DKIM/DMARC, `SMTP_URL`, `MAIL_FROM` ([Production email](../README.md#production-email)). Do not set `MAIL_TRANSPORT`.
5. Generate `EMAIL_WEBHOOK_SECRET` and point the provider's bounce and complaint notifications at `POST /api/webhooks/email-events`.
6. Run the worker image (`ghcr.io/<owner>/beehub-worker:sha-<short>`, the same tag as the app; `npm run worker` outside Docker) with the same environment as the app. Only if the host cannot run a second process: generate `CRON_SECRET` and call `POST /api/cron/run-jobs` every minute.
7. Uploads: one instance can keep `STORAGE_DRIVER=local` on a persistent volume; several instances need `STORAGE_DRIVER=s3` and a private bucket ([Media storage](../README.md#media-storage)).
8. Several instances: build the image once with `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (above) and run that image everywhere.
9. Leave `JOBS_INLINE` and `SCRYPT_FAST` unset; they are for tests.
10. Start the app and check its logs: a configuration error stops it at boot with `Invalid environment configuration: ...`. Then check `GET /api/health`.
11. **(human)** First admin. Sign up through the app with the operator's address and verify it, then run the bootstrap bundled in the deployed worker image (`dist/admin-bootstrap.cjs`; the image has no sources or `tsx`, so not `npm run admin:bootstrap`), with the app's environment and `DATABASE_URL` (the app role, not the migration role). On the VPS stack ([vps.md](deploy/vps.md#9-create-the-first-admin)):
    ```
    cd /opt/beehub
    IMAGE_TAG=$(cat state/current-tag) docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production \
      run --rm --no-deps worker node --conditions=react-server dist/admin-bootstrap.cjs you@example.com
    ```
    It promotes that account to `ADMIN` once, while no admin exists, writes `moderation.role_changed` (actor `system`) to the audit log and signs the account out. Sign in again, enrol two-factor authentication and appoint further moderators and admins on `/moderation/staff`. Never run `npm run db:seed` against production: it creates an admin with a published password, and it refuses a non-local `DATABASE_URL` or `NODE_ENV=production`.
