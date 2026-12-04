# Database backup and restore runbook

How BeeHub's Postgres data is backed up, how to get it back, and how to prove that works. It covers audit finding **OPS-08** (issue #18).

**Status:** the scripts and this procedure exist; the hosting provider is not chosen yet, and no drill has run against a managed instance. Every target below is a **proposal** until the owner signs it off and a drill confirms it. See [What a human still has to do](#what-a-human-still-has-to-do).

## Contents

- [Targets (proposed)](#targets-proposed)
- [Two layers of backup](#two-layers-of-backup)
- [Requirements for the managed Postgres](#requirements-for-the-managed-postgres)
- [The scripts](#the-scripts)
- [Restore procedures](#restore-procedures)
- [Restore drill](#restore-drill)
- [Uploads are not in the database](#uploads-are-not-in-the-database)
- [What a human still has to do](#what-a-human-still-has-to-do)

## Targets (proposed)

| | Production | Staging |
| --- | --- | --- |
| **RPO** (data we can lose) | ≤ 5 minutes, through point-in-time recovery | ≤ 24 hours |
| **RTO** (time until the app serves again) | ≤ 1 hour for a point-in-time restore; ≤ 4 hours from an off-site logical dump | 1 business day |
| Automated backups | Daily snapshots plus continuous WAL archiving | Daily snapshots |
| PITR window | 14 days (7 days at least) | 7 days |
| Off-site logical dumps | Daily, kept 30 days, in a different account or region | None |
| Encryption at rest | Required (provider-managed or customer-managed keys) | Required |

Why these numbers: the app is a social and collaboration product, so losing more than a few minutes of posts, messages and applications would be visible to members, while an hour of downtime is tolerable before launch scale. Replace them with the measured values once the first drill has run, and record any change in the [drill log](#drill-log).

## Two layers of backup

1. **Provider backups with PITR** (primary). The managed service snapshots the instance daily and archives the write-ahead log, so it can restore to any second inside the PITR window. This is what meets the RPO. It can't protect against losing the provider account or region.
2. **Logical dumps** (secondary, provider-independent). `scripts/db/backup.sh` takes a `pg_dump` of the database. A scheduled job (to be set up with the infrastructure) copies the dump and its `.sha256` file to storage in another account or region. This survives an account or region loss and lets us move providers, at the cost of a larger RPO (up to 24 hours) and a slower restore.

## Requirements for the managed Postgres

Use this as the checklist when choosing the provider (Neon, RDS, Cloud SQL, Azure Database for PostgreSQL, Supabase and others all fit).

- [ ] Postgres **16** (the app's CI and `docker-compose.yml` run 16; 17 also works).
- [ ] Automated daily backups with a configurable retention.
- [ ] Point-in-time recovery with a window of at least 7 days, restoring into a **new** instance or branch.
- [ ] Encryption at rest, and TLS required for connections (`sslmode=require` or stricter in `DATABASE_URL`).
- [ ] The `citext` and `pg_trgm` extensions are allowed. The first migration (`prisma/migrations/20261111033628_init`) runs `CREATE EXTENSION IF NOT EXISTS` for both; both are trusted extensions, so the database owner can create them without superuser.
- [ ] Separate instances (or projects) for staging and production, provisioned as code with the rest of the infrastructure (INFRA-01).
- [ ] An app role that owns the database but is not a superuser, and a separate role for backups if the provider supports it.

## The scripts

All three live in `scripts/db/` and run in Bash (Linux, macOS, or Git Bash on Windows). They need the PostgreSQL client tools (`pg_dump`, `pg_restore`, `psql`) at the **same major version as the server or newer**.

Every script takes the connection URL as an argument. None of them reads `DATABASE_URL` or falls back to libpq's `localhost:5432`, and they reject a URL that doesn't name its host, port and database. They drop Prisma-only query parameters such as `?schema=public`, so you can paste the app's `DATABASE_URL`. Prefer leaving the password out of the URL and supplying it with `PGPASSWORD` or a `~/.pgpass` file: that keeps it out of the process list and shell history. If a password does go in the URL, percent-encode its `/`, `?`, `@` (and `:`, `#`, `%`) characters, for example `@` as `%40`. Logs mask any password that is in the URL.

| Script | What it does |
| --- | --- |
| `scripts/db/backup.sh <url> [dir]` | `pg_dump` in custom format, without owners or grants, to `<dir>/<database>-<UTC time>.dump` (default `./backups`, which git ignores), plus a `.sha256` file. Prints the size and how long it took. |
| `scripts/db/restore.sh <target-url> <dump>` | Checks the checksum and the archive, **refuses a target that already has tables**, then has `pg_restore` write the SQL to a temporary file and applies it with `psql -1 -f`, in a single transaction, so a failure leaves the target empty. Prints how long it took. |
| `scripts/db/verify-restore.sh <url> [source-url]` | Checks Postgres ≥ 16, the `citext` and `pg_trgm` extensions, that no Prisma migration failed, the applied migrations against `prisma/migrations`, and exact row counts for every table. With a source URL it compares the counts table by table. Prints `RESTORE VERIFIED` or exits non-zero. |

The row-count comparison is exact only when the source hasn't changed since the backup, such as a quiesced staging database or two restores of the same dump. Against a live production database, expect small differences in busy tables and judge them by hand.

`tests/integration/db-backup-restore.test.ts` runs the full round trip (back up the test database, restore into a scratch database, verify, refuse a second restore over it) on every CI run.

## Restore procedures

Never restore over the production database. Every procedure below restores into a **new** database or instance, checks it, and only then moves the app to it. Keep the old instance, untouched, until the incident review is done.

### A. Point-in-time recovery (data loss or corruption in production)

1. Decide the target time: just before the bad write or deploy. Use the app logs and the `AuditLog` table to find it.
2. In the provider's console or CLI, restore the production instance **to that time into a new instance**. Note the time you started (the RTO clock).
3. Run the checks against the new instance:
   ```bash
   scripts/db/verify-restore.sh "postgresql://app@new-host:5432/collab_hub?sslmode=require"
   ```
4. Spot-check the data that triggered the restore: the rows that were lost exist, and the bad change is gone.
5. Disable auto-deploy (see [Rollback](../deploy.md#rollback) in the deploy runbook), scale the app and the background `worker` to zero (or turn on maintenance mode), then point `DATABASE_URL` at the new instance on the host (app and worker share it) and in the GitHub `production` environment secret if the Deploy workflow runs migrations. Run the **Deploy** workflow manually, or your host's release command when `MIGRATIONS=host`: if the restored data is older than the current code, its `prisma migrate deploy` step brings the schema forward; `verify-restore.sh` warns when that's needed. Bring the worker back with the app, and re-enable auto-deploy afterwards.
6. Check `/api/health`, sign in, open the feed and a conversation. Note the time: that's the RTO you achieved.
7. Writes made after the target time are lost. If they matter, export them from the old instance and replay them by hand.

### B. Restore from a logical dump (provider, account or region lost)

1. Create a new, empty database on the replacement server (any Postgres 16+).
2. Fetch the latest dump and its `.sha256` file from off-site storage.
3. Restore and verify:
   ```bash
   scripts/db/restore.sh "postgresql://app@new-host:5432/collab_hub?sslmode=require" ./collab_hub-20270101T020000Z.dump
   scripts/db/verify-restore.sh "postgresql://app@new-host:5432/collab_hub?sslmode=require"
   ```
4. Continue from step 5 of procedure A.

### C. Recover a few rows (one record deleted by mistake)

Restore (A or B) into a **scratch** database, copy the needed rows out with `psql` (`\copy (SELECT …) TO 'rows.csv' CSV`), insert them into production in a reviewed transaction, then drop the scratch database. Mind the foreign keys: restore parents before children.

## Restore drill

Run a drill before the public launch, then every quarter and after any change to the provider or backup setup. A drill restores **staging** or a copy of production into a scratch instance; it never touches the live database.

1. Note the time of the most recent backup or the PITR target, and the start time.
2. Restore it into a new scratch instance (procedure A for the provider layer, B for the latest off-site dump; alternate between them).
3. Run `scripts/db/verify-restore.sh <scratch-url>`. For a dump of a quiesced staging database, also pass the source URL to compare row counts.
4. Point a staging app at the scratch instance and smoke-test: sign in, feed, profile, messages, search.
5. Note the end time. **Observed RPO** = start of the incident (or the drill) minus the time of the newest restorable data. **Observed RTO** = end time minus start time.
6. Delete the scratch instance and add a row to the drill log below. If a target was missed, open an issue.

To rehearse the scripts locally, use a database you create for the purpose and drop afterwards:

```bash
createdb -h localhost -p 5434 -U hub collab_hub_drill
scripts/db/backup.sh postgresql://hub@localhost:5434/collab_hub ./backups
scripts/db/restore.sh postgresql://hub@localhost:5434/collab_hub_drill ./backups/collab_hub-<time>.dump
scripts/db/verify-restore.sh postgresql://hub@localhost:5434/collab_hub_drill postgresql://hub@localhost:5434/collab_hub
dropdb -h localhost -p 5434 -U hub collab_hub_drill
```

### Drill log

| Date | Environment | Layer (PITR / dump) | Backup age | Observed RPO | Observed RTO | Verified by | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| _none yet_ | | | | | | | The first drill is required before launch. |

## Uploads are not in the database

Profile pictures, covers and post images are stored by the media storage driver (see [Media storage](../../README.md#media-storage)): files under `UPLOAD_DIR` (the `uploads` volume in `docker-compose.yml`) with `STORAGE_DRIVER=local`, or objects in a bucket with `STORAGE_DRIVER=s3`. The database only holds their metadata. A database restore without the files leaves broken images. With the local driver, back up that volume on the same schedule as the off-site dumps. With S3-compatible storage, turn on bucket versioning and cross-region replication instead. Restore the files from the same point in time as the database.

## What a human still has to do

- [ ] Choose the managed Postgres provider against the [requirements](#requirements-for-the-managed-postgres), and provision staging and production as code (INFRA-01).
- [ ] Turn on automated backups and PITR, set the retention, and confirm encryption at rest.
- [ ] Schedule `scripts/db/backup.sh` against production and the copy of each dump to off-site storage, with an alert when it fails.
- [ ] Sign off the [targets](#targets-proposed) or change them.
- [ ] Run the first [restore drill](#restore-drill) on the managed instance, fill in the drill log, and update the targets with the observed RPO and RTO.
