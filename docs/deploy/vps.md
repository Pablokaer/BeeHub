# Deploying to a VPS with Docker Compose

The owner chose a **VPS running Docker Compose** (issue #168). The provider is open: Hetzner, DigitalOcean, Hostinger or any other host works, because nothing here uses a provider API. This page takes a fresh **Ubuntu 24.04** server to a running, backed-up BeeHub, and covers rollback. The pipeline itself (images, tags, the Deploy workflow) is described in [docs/deploy.md](../deploy.md); the production variables in [docs/PRODUCTION.md](../PRODUCTION.md).

## Contents

- [What runs on the server](#what-runs-on-the-server)
- [1. Provision the server](#1-provision-the-server)
- [2. Install Docker](#2-install-docker)
- [3. Lay out the deploy directory](#3-lay-out-the-deploy-directory)
- [4. Database: managed (recommended) or bundled](#4-database-managed-recommended-or-bundled)
- [5. Configure the environment](#5-configure-the-environment)
- [6. DNS and HTTPS](#6-dns-and-https)
- [7. First deploy](#7-first-deploy)
- [8. Automatic deploys from GitHub](#8-automatic-deploys-from-github)
- [9. Create the first admin](#9-create-the-first-admin)
- [10. Backups and the restore drill](#10-backups-and-the-restore-drill)
- [11. Log retention](#11-log-retention)
- [12. Rollback](#12-rollback)
- [Day-to-day commands](#day-to-day-commands)
- [Staging](#staging)

## What runs on the server

```
Internet ──443/80──> caddy ──> web:3000 ──> Postgres (managed, or the bundled `db` container)
                                worker ───┘   (jobs and the scheduler for recurring tasks)
                     migrate (one-off, before each release)
```

| File | Purpose |
| --- | --- |
| `deploy/docker-compose.prod.yml` | The stack: `caddy`, `web`, `worker`, the one-off `migrate` (profile `migrate`), the optional `db` (profile `db`) and, on staging, the `mailpit` mail sandbox (profile `mailsandbox`). Health checks, restart policies, log rotation, resource limits, named volumes. |
| `deploy/Caddyfile` | Automatic HTTPS, access logs kept 200 days, fallback security headers (never a second CSP: the app sends its own), and the staging noindex switch (`SITE_INDEXABLE=false`). |
| `deploy/.env.production.example` | Every production variable the app validates (`src/server/env.ts`), plus the stack settings. |
| `deploy/.env.staging.example` | The staging server's `.env.production`: same variables, with `SITE_INDEXABLE=false`, the bundled Postgres and the Mailpit mail sandbox ([Staging](#staging)). |
| `deploy/.env.migrate.example`, `deploy/.env.postgres.example` | The migration role's URL, and the bundled Postgres passwords: kept apart so they never reach the web or worker containers. |
| `deploy/postgres/init-roles.sh` | Creates the migration and app roles when the bundled Postgres starts on an empty volume. |
| `scripts/deploy/deploy.sh` | Pull, migrate, `up --wait`, readiness and version check, automatic rollback, tag history. |
| `scripts/deploy/backup.sh` | Nightly database dump (`scripts/db/backup.sh`), uploads archive and access-log mirror, copied off-site with rclone. |

The worker is also the scheduler (`src/server/jobs/schedule.ts`), so there is no cron container and `CRON_SECRET` stays empty. Images are always pinned to an immutable `sha-<short>` tag through `IMAGE_TAG`; the server never runs `latest`.

**Size.** 2 vCPU and 4 GB RAM is comfortable with a managed database; add 2 GB with the bundled Postgres. The default limits in the compose file (web 1 GB, worker 768 MB, db 1 GB, Caddy 256 MB) fit that and can be changed in `.env.production`. Choose a region close to the users (and, for Brazilian users' personal data, check the transfer rules in [docs/privacy](../privacy)).

## 1. Provision the server

Create the server with your SSH public key (every provider offers this at creation), then log in as root once.

```bash
ssh root@SERVER_IP
apt update && apt full-upgrade -y
timedatectl set-timezone UTC          # logs, backups and cron in UTC
```

**Non-root deploy user, SSH keys only.**

```bash
adduser --disabled-password --gecos "" deploy
usermod -aG sudo deploy
passwd deploy                          # a password for sudo only; SSH will not accept it
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
cp /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys && chmod 600 /home/deploy/.ssh/authorized_keys

cat > /etc/ssh/sshd_config.d/10-beehub.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowUsers deploy
MaxAuthTries 3
EOF
sshd -t && systemctl restart ssh
```

Before closing the root session, open a **second** terminal and check `ssh deploy@SERVER_IP` works and `sudo -v` accepts the password. From now on, work as `deploy`.

**Firewall (ufw).** Only SSH, HTTP and HTTPS (HTTP/3 is UDP 443).

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
sudo ufw status verbose
```

Docker publishes container ports through its own iptables rules, **ahead of ufw**: a published port is reachable even if ufw denies it. The compose file therefore publishes only Caddy's 80 and 443; `web` and `db` are on the internal `beehub` network only. Never add a `ports:` entry to them. If the provider has a cloud firewall, mirror the same three rules there as a second layer.

**Automatic security updates.**

```bash
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades       # answer Yes
sudo tee /etc/apt/apt.conf.d/52beehub-reboot <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
EOF
```

A kernel update reboots the server at 04:30 UTC when needed; every service has `restart: unless-stopped`, so the stack comes back on its own (a minute of downtime). Pick a quieter time if the users' night is elsewhere.

**fail2ban** (bans IPs that keep failing SSH logins):

```bash
sudo apt install -y fail2ban
sudo tee /etc/fail2ban/jail.local <<'EOF'
[DEFAULT]
bantime = 1h
findtime = 10m
maxretry = 5
backend = systemd

[sshd]
enabled = true
EOF
sudo systemctl enable --now fail2ban
sudo fail2ban-client status sshd
```

**Swap** (optional, for a 2 to 4 GB server; it keeps a memory spike from killing Postgres):

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 2. Install Docker

Docker Engine and the Compose plugin from Docker's apt repository (the Ubuntu `docker.io` package lags behind and lacks the plugin):

```bash
sudo apt install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Default log rotation for any container, and keep containers running while the daemon restarts (unattended-upgrades updates Docker too):

```bash
sudo tee /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "20m", "max-file": "5" },
  "live-restore": true
}
EOF
sudo systemctl restart docker
sudo usermod -aG docker deploy      # then log out and back in
docker compose version              # needs v2.24 or newer (env_file `required:`)
```

Membership of the `docker` group is equivalent to root on this server. Only the `deploy` user has it, and only SSH keys can log in as `deploy`.

## 3. Lay out the deploy directory

```bash
sudo install -d -o deploy -g deploy -m 750 /opt/beehub
```

```
/opt/beehub/
  deploy/        docker-compose.prod.yml, Caddyfile, postgres/, the *.example files, and YOUR .env.* files
  scripts/       deploy/ (deploy.sh, backup.sh) and db/ (backup, restore, verify)
  prisma/        migrations/ (only read by the restore check)
  state/         current-tag, previous-tag, deploy-history.log, backup.log (written by the scripts)
  backups/       the last BACKUP_KEEP_DAYS days of backups
```

Every automatic deploy re-uploads `deploy/`, `scripts/` and `prisma/migrations` from the commit it deploys; it never touches the `.env.*` files. For the first time, copy them from a checkout of the repository on your machine:

```bash
tar -czf - deploy scripts/deploy scripts/db prisma/migrations | ssh deploy@SERVER_IP 'tar -xzf - -C /opt/beehub'
```

## 4. Database: managed (recommended) or bundled

**Managed Postgres 16 (recommended for production).** Automated backups with point-in-time recovery, patching and failover are the provider's job, which a single VPS cannot match ([backup runbook](../ops/backup-restore-runbook.md#requirements-for-the-managed-postgres)). Create it in the same region, restrict access to the VPS's IP, require TLS, and run the role SQL from [README "Database connections, roles and shutdown"](../../README.md#database-connections-roles-and-shutdown) once as the admin user. Leave `COMPOSE_PROFILES` empty, and use the provider's URLs with `?sslmode=require`.

**Bundled Postgres 16 (single box).** For a small launch or staging: set `COMPOSE_PROFILES=db`. The data lives in the `pgdata` volume on this server, so the [off-site backups](#10-backups-and-the-restore-drill) are the only thing protecting it: there is no point-in-time recovery (RPO is the age of the last nightly dump), and a lost server means a restore. The container is not published on any port. On first start, `deploy/postgres/init-roles.sh` creates `beehub_migrator` (owns the schema) and `beehub_app` (rows only) with the passwords from `.env.postgres`.

## 5. Configure the environment

```bash
cd /opt/beehub/deploy
cp .env.production.example .env.production
cp .env.migrate.example .env.migrate
cp .env.postgres.example .env.postgres        # bundled Postgres only
chmod 600 .env.production .env.migrate .env.postgres
openssl rand -base64 32                        # TWO_FACTOR_ENCRYPTION_KEY, EMAIL_WEBHOOK_SECRET, METRICS_TOKEN
openssl rand -hex 24                           # database passwords (hex: safe inside a URL)
```

Fill in every value; the comments in each file say what it needs. The essentials:

- `IMAGE_REPO=ghcr.io/<owner>/beehub` (lower case), `DOMAIN`, `ACME_EMAIL`, and `APP_URL=https://<DOMAIN>`.
- `DATABASE_URL` uses the **app** role; `.env.migrate` holds `MIGRATION_DATABASE_URL` for the **migration** role. Bundled: host `db`, port `5432`, database `collab_hub`, with the passwords from `.env.postgres`.
- `TRUSTED_PROXY_HOPS=1` (Caddy). `TWO_FACTOR_ENCRYPTION_KEY`: keep a copy in your password manager; losing it voids every 2FA enrolment. Leave `TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS` empty; it is only for [rotating the key](../PRODUCTION.md#rotating-two_factor_encryption_key).
- `SMTP_URL` and `MAIL_FROM` from your e-mail provider ([Production email](../../README.md#production-email)).
- `CSP_REPORT_ONLY=true` for the first deploy only ([README](../../README.md#environment-variables), "Rolling out the Content Security Policy").
- Never quote values and never put a `$` in one (URL-encode it as `%24`): Compose and `docker run --env-file` read the same file differently otherwise.

The app and the worker **refuse to start** on a missing or unsafe value and log `Invalid environment configuration: ...`; [PRODUCTION.md](../PRODUCTION.md) lists every check. Keep an encrypted copy of the three files off the server (a password manager): they are needed to rebuild it.

## 6. DNS and HTTPS

At your DNS provider, point the domain at the server: an `A` record to the IPv4 address, and an `AAAA` record to the IPv6 address if the server has one (or none at all; a wrong `AAAA` breaks certificate issuance). Optionally add a `CAA` record allowing `letsencrypt.org`. Check with `dig +short DOMAIN` before the first deploy.

Caddy requests the certificate on start, renews it on its own, and redirects HTTP to HTTPS. It needs ports 80 and 443 open (above) and DNS already pointing here; until then it retries and logs the error (`docker compose ... logs caddy`). The certificates live in the `caddy_data` volume: keep it, or a rebuilt server may hit Let's Encrypt's rate limits.

## 7. First deploy

The images are private GHCR packages. The Deploy workflow logs the server in with its own short-lived token for each deploy ([section 8](#8-automatic-deploys-from-github)). For a manual deploy, log in once with a classic personal access token that has only `read:packages`:

```bash
docker login ghcr.io -u <github-user>          # paste the token; stored in ~/.docker/config.json
```

Find the tag to deploy: the `sha-<short>` of the latest successful **Deploy** run (Actions > Deploy > the run's summary), or the package page on GitHub. Then:

```bash
cd /opt/beehub
scripts/deploy/deploy.sh sha-abc1234
```

It pulls the three images, runs `migrate` (starting the bundled Postgres first if enabled), starts everything with `docker compose up -d --wait`, then checks from inside the web container that `/api/health/ready` answers 200 and reports `version` equal to the tag's sha (images built before the readiness probe reported a version are checked on status only). Finally it records the tag in `state/current-tag`. Then open `https://DOMAIN`.

If the app does not come up, `docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production logs web worker` shows the reason (usually an environment check).

## 8. Automatic deploys from GitHub

The Deploy workflow (`.github/workflows/deploy.yml`) deploys every green commit on `main` over SSH, first to [staging](#staging), then, after a reviewer approves, to production. Each GitHub environment holds its own values: set these in **Settings > Environments > `production`** for this server, and the same names with the staging server's values in **`staging`** (restrict both environments to the `main` branch; add required reviewers to `production`, the approval gate):

| Name | Kind | Value |
| --- | --- | --- |
| `VPS_HOST` | secret | The server's IP or host name. Setting it turns the VPS deploy on. |
| `VPS_USER` | secret | `deploy` |
| `VPS_SSH_KEY` | secret | A private key made **only** for the workflow: `ssh-keygen -t ed25519 -N "" -C beehub-deploy -f beehub-deploy`. Append `beehub-deploy.pub` to `/home/deploy/.ssh/authorized_keys`, store the private key here, and delete the local copies. |
| `VPS_KNOWN_HOSTS` | secret | The server's host key line: `ssh-keyscan -t ed25519 SERVER_IP`. Check its fingerprint (`ssh-keygen -lf -` on that line) against `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` run on the server, so a spoofed host is never trusted. |
| `PUBLIC_URL` | variable | `https://DOMAIN`, for the public smoke check. |
| `VPS_PORT` | variable | Optional, default `22`. |
| `VPS_DEPLOY_DIR` | variable | Optional, default `/opt/beehub`. |

With `VPS_HOST` set, the workflow:

1. builds and pushes the images (`image` job);
2. for each environment in turn (`staging`, then `production` once approved; `deploy-environment.yml`), skips the runner migration: the server migrates, so no database secret belongs in GitHub and the database stays private;
3. uploads this commit's `deploy/`, `scripts/` and `prisma/migrations` to `VPS_DEPLOY_DIR`, then runs `deploy.sh --registry-token-stdin sha-<short>` over SSH with the workflow's `GITHUB_TOKEN` (valid only while the job runs, used through a throwaway Docker config);
4. moves `staging` (or `latest`, for production) only if the deploy succeeded, then runs the public smoke check on `PUBLIC_URL`: readiness must report this run's sha as `version`, and `/`, `/login` and `/terms` must answer 200 with a CSP header; on failure it prints a `deploy.sh --rollback` hint ([docs/deploy.md](../deploy.md#rollback)). On staging it then runs the noindex check.

Without `VPS_HOST` the step prints a notice and does nothing. The SSH step uses plain `ssh` with `StrictHostKeyChecking=yes`, no third-party action.

## 9. Create the first admin

Sign up on the site with the operator's address and verify it. Then promote it once with the admin bootstrap (`scripts/admin/bootstrap.ts`, `npm run admin:bootstrap` in development); it refuses once any admin exists, writes the change to the audit log and signs the account out. The worker image has no sources or `tsx`, but ships the script bundled as `dist/admin-bootstrap.cjs` (`scripts/build-worker.mjs`), so run it as a one-off container of the **deployed** worker image, with the app's environment (`.env.production`, the app role, never the migration role):

```bash
cd /opt/beehub
IMAGE_TAG=$(cat state/current-tag) docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production \
  run --rm --no-deps worker node --conditions=react-server dist/admin-bootstrap.cjs you@your-domain
```

It prints `@<username> is now an ADMIN` and exits 0, or `Refused: ...` and exits 1. Sign in again, enrol two-factor authentication and appoint further staff on `/moderation/staff`. Never run `npm run db:seed` against production.

### Operator commands in the worker image

The other one-off commands production needs are bundled next to the bootstrap and run the same way, as a one-off container of the deployed worker image (`--no-deps` leaves the running services alone):

| Bundle | Source (`npm run` name in development) | Runbook |
|---|---|---|
| `dist/admin-bootstrap.cjs` | `scripts/admin/bootstrap.ts` (`admin:bootstrap`) | [above](#9-create-the-first-admin) |
| `dist/sign-out-everyone.cjs` | `scripts/security/sign-out-everyone.ts` (`security:sign-out-everyone`) | [incident response](../ops/incident-response.md#sign-out-everyone) |
| `dist/reencrypt-two-factor.cjs` | `scripts/security/reencrypt-two-factor.ts` (`security:reencrypt-2fa`) | [Rotating `TWO_FACTOR_ENCRYPTION_KEY`](../PRODUCTION.md#rotating-two_factor_encryption_key) |

```bash
cd /opt/beehub
IMAGE_TAG=$(cat state/current-tag) docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production \
  run --rm --no-deps worker node --conditions=react-server dist/<script>.cjs <arguments>
```

Arguments go straight after the bundle, without the `--` that `npm run` needs.

## 10. Backups and the restore drill

The targets and procedures are in the [backup and restore runbook](../ops/backup-restore-runbook.md). On a VPS:

- **Managed Postgres:** its automated backups with point-in-time recovery are the first layer. The nightly dump below is the second, off-site layer.
- **Bundled Postgres:** the nightly dump is the only layer. Consider running it more than once a day.

`scripts/deploy/backup.sh` runs `scripts/db/backup.sh` in a `postgres:16` client container on the `beehub` network (as the migration role, which can read every table), archives the `uploads` volume (skipped with `STORAGE_DRIVER=s3`; turn on bucket versioning instead), mirrors the Caddy access logs, copies everything off-site with rclone and keeps 7 days locally.

**Off-site storage.** Any rclone backend in a different provider or region than the server: an S3-compatible bucket, Backblaze B2, an SFTP box. The dumps hold personal data, so wrap the remote in an rclone `crypt` remote and keep its passwords in your password manager:

```bash
sudo apt install -y rclone
rclone config      # create e.g. `offsite-raw` (your bucket), then `offsite` of type crypt over offsite-raw:beehub-backups
```

Give the bucket a lifecycle rule: delete dumps and upload archives after 30 days, and files under `caddy-logs/` after 200 days ([Log retention](#11-log-retention)). Give the access key write access to that bucket only.

**Schedule it** (`crontab -e` as `deploy`):

```cron
BACKUP_RCLONE_REMOTE=offsite:
15 3 * * * /opt/beehub/scripts/deploy/backup.sh >> /opt/beehub/state/backup.log 2>&1
```

Check the log the next morning, and set up an alert on failures (for example a dead man's switch service pinged at the end of a successful run).

**Restore drill.** Run one before launch and every quarter, and record it in the runbook's [drill log](../ops/backup-restore-runbook.md#drill-log). On the server, into a scratch Postgres that never touches the live one:

```bash
cd /opt/beehub
docker run -d --name restore-drill --network beehub -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=drill postgres:16
sleep 10
DUMP=$(ls -t backups/*.dump | head -n 1)       # or fetch an older one from off-site with rclone copy
docker run --rm --network beehub -v /opt/beehub:/beehub:ro postgres:16 bash -c "
  bash /beehub/scripts/db/restore.sh postgresql://postgres:drill@restore-drill:5432/drill /beehub/$DUMP &&
  bash /beehub/scripts/db/verify-restore.sh postgresql://postgres:drill@restore-drill:5432/drill"
docker rm -f restore-drill
```

`verify-restore.sh` must print `RESTORE VERIFIED`. Restore an uploads archive into a scratch directory too (`tar -tzf backups/uploads-*.tar.gz | head`) to prove it is readable. Note the observed RPO and RTO.

**Restoring for real (server lost).** Provision a new server (sections 1 to 6), restore the three `.env.*` files from your password manager, `rclone copy` the latest dump and archives back, then: for the bundled Postgres, start only `db` (`docker compose ... --profile db up -d db`), restore the dump into it as `beehub_migrator`, and recreate the uploads volume from its archive; then deploy the last good tag. For a managed database, follow the runbook's procedures A or B.

## 11. Log retention

Marco Civil da Internet (Lei 12.965/2014, art. 15) requires keeping **access logs** (who connected, when, from which IP) for **at least 6 months**, under confidentiality. On this setup:

| Log | Where | Kept |
| --- | --- | --- |
| HTTP access log (IP, time, method, path, status) | Caddy, JSON files in the `caddy_logs` volume, rotated at 100 MB | **200 days** (`roll_keep_for 4800h` in the Caddyfile), mirrored off-site nightly; the bucket rule deletes them after 200 days |
| Application access log (sign-ins, sign-outs with IP) | The app's audit log, in the database | `AUDIT_LOG_RETENTION_DAYS`, default 365, never below 183 (enforced at start-up) |
| Container stdout (app and worker JSON logs) | Docker `json-file`, 5 x 20 MB per container | Operational only: rotated within days, not the legal record |

Caddy redacts the `Cookie`, `Set-Cookie` and `Authorization` headers by default; the Caddyfile also redacts the `token` query parameter of e-mail links and drops the `Referer`. These logs are personal data: only the operator reads them, and they are deleted when the period ends. A court order to preserve logs for longer (art. 15 §2) means copying the relevant files out before rotation removes them. Keep the server clock on UTC with NTP (Ubuntu's default `systemd-timesyncd`; check `timedatectl`).

## 12. Rollback

`deploy.sh` already rolls back on its own: when the new release fails `up --wait` or the readiness/version check, it starts the previous tag again and exits 1 (the workflow run fails and `latest` stays put). A failed pull or migration changes nothing that runs.

To roll back by hand (a bug found after a good deploy):

1. Stop automatic deploys first, or the next merge redeploys: disable the Deploy workflow (Actions > Deploy > Disable workflow).
2. On the server:

   ```bash
   cd /opt/beehub
   scripts/deploy/deploy.sh --rollback          # the tag in state/previous-tag, without its migrate image
   # or any known good tag:
   scripts/deploy/deploy.sh --skip-migrate sha-1234abc
   tail state/deploy-history.log
   ```

3. Check `https://DOMAIN/api/health/ready`, fix forward on `main`, then re-enable the workflow.

Migrations are forward-only: a rollback runs the older code against the newer schema, which works because migrations are written to be backward compatible ([docs/deploy.md, Rollback](../deploy.md#rollback)). A bad migration is fixed with a new one, or as a last resort by restoring the database ([section 10](#10-backups-and-the-restore-drill)).

## Day-to-day commands

```bash
cd /opt/beehub
alias dc='IMAGE_TAG=$(cat state/current-tag) docker compose -f deploy/docker-compose.prod.yml --env-file deploy/.env.production'
dc ps                                  # state and health of every service
dc logs -f --tail 100 web worker       # application logs
dc restart worker
dc up -d --scale worker=2 --no-recreate   # more job throughput (workers never share a job)
dc exec db psql -U postgres collab_hub    # bundled Postgres, maintenance only
docker image prune -a --filter until=720h # free disk: images unused for 30 days
```

Changing `.env.production` takes effect on the next deploy, or now with `dc up -d` (Compose recreates the containers whose environment changed).

## Staging

Every release runs on staging before production: the same `sha-` images and migrations, on a **separate server, database and domain**, with a **mail sandbox**, and never indexed by search engines. The Deploy workflow deploys staging automatically from `main`; production follows only after staging passed and a reviewer approved ([docs/deploy.md](../deploy.md#environments-staging-and-production)).

**Server.** A second, small server (1 to 2 vCPU, 2 GB RAM is enough), set up exactly like production with sections 1 to 6 above, with its own SSH key for the workflow. A separate box keeps staging's data, load and secrets away from production. (Running both stacks on one server is not supported by this blueprint: each stack's Caddy needs ports 80 and 443.)

**Domain.** Its own name, for example `staging.<your-domain>`, with an `A` record to the staging server.

**Environment.** Use the staging example as the server's `.env.production` (deploy.sh and the compose file read that name on every server):

```bash
cd /opt/beehub/deploy
cp .env.staging.example .env.production
cp .env.migrate.example .env.migrate
cp .env.postgres.example .env.postgres
chmod 600 .env.production .env.migrate .env.postgres
```

Fill it in with **new** secrets (never production's). Lines marked `STAGING` in the file differ from production:

- `SITE_INDEXABLE=false`: Caddy sends `X-Robots-Tag: noindex, nofollow` on every response and answers `/robots.txt` with `Disallow: /`; the app reads the same switch for its own `robots.txt`, sitemap and header (why both: [docs/deploy.md, Staging](../deploy.md#staging)). The staging release fails if either is missing.
- `COMPOSE_PROFILES=db,mailsandbox`: the bundled Postgres (staging data is disposable; never restore a production dump here, it would copy real people's data to a less protected server) and the Mailpit sandbox.
- `SMTP_URL=smtp://mailpit:1025`: every e-mail stays in Mailpit and nothing is delivered. Read the inbox (verification and reset links included) through an SSH tunnel; the UI is never public:

  ```bash
  ssh -L 8025:127.0.0.1:8025 deploy@STAGING_SERVER_IP    # then open http://localhost:8025
  ```

- `APP_URL`/`DOMAIN`: the staging domain. `ALLOWED_ORIGINS`: the `https` origins of preview deployments that post to staging, if any.
- Smaller resource limits for the small server.

**GitHub.** In **Settings > Environments > `staging`** (deployment branches: `main`; no reviewers) set `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` for the staging server and `PUBLIC_URL=https://staging.<your-domain>`, as in [section 8](#8-automatic-deploys-from-github). Until they exist the staging job only prints notices and production still deploys after approval.

**Admin and backups.** Create a staging admin as in [section 9](#9-create-the-first-admin). Backups are optional on staging (the data is disposable); the restore drill can run here.

Deploying or rolling back staging by hand works as in sections 7 and 12, on the staging server.
