#!/usr/bin/env bash
# Nightly backup of a VPS deployment (deploy/docker-compose.prod.yml), meant for cron (docs/deploy/vps.md):
#   15 3 * * *  /opt/beehub/scripts/deploy/backup.sh >> /opt/beehub/state/backup.log 2>&1
#
# Writes to $BACKUP_DIR (default $DEPLOY_DIR/backups):
#   <database>-<UTC>.dump (+ .sha256)  scripts/db/backup.sh run in a Postgres client container on the `beehub`
#                                      network, as the migration role from deploy/.env.migrate (the app role
#                                      cannot read _prisma_migrations)
#   uploads-<UTC>.tar.gz               the `uploads` volume (skipped with STORAGE_DRIVER=s3: back up the bucket)
#   caddy-logs/                        a mirror of the Caddy access logs (rotated files never change), kept
#                                      off-site for the legal period (Marco Civil art. 15)
# then copies the directory off-site with rclone when BACKUP_RCLONE_REMOTE is set (any rclone remote: S3, B2,
# SFTP, ...; use an rclone `crypt` remote, the dumps hold personal data), and deletes local copies older than
# BACKUP_KEEP_DAYS (default 7). Off-site retention is the bucket's lifecycle rule (30 days proposed,
# docs/ops/backup-restore-runbook.md). Exits non-zero on any failure, so cron mail or a monitor notices.
#
# Environment: DEPLOY_DIR, BACKUP_DIR, BACKUP_KEEP_DAYS, BACKUP_RCLONE_REMOTE (e.g. offsite:beehub-backups),
# BACKUP_PG_IMAGE (default postgres:16; use the major version of the server, pg_dump must not be older).
set -euo pipefail

log() { printf '%s backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "error: $*" >&2; exit 1; }

DEPLOY_DIR="${DEPLOY_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
BACKUP_DIR="${BACKUP_DIR:-$DEPLOY_DIR/backups}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-7}"
BACKUP_PG_IMAGE="${BACKUP_PG_IMAGE:-postgres:16}"
PROJECT=beehub
NETWORK=beehub

# The value of KEY in an env file, without surrounding quotes.
env_value() {
  local line
  line="$(grep -E "^$2=" "$1" | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%\"}"; line="${line#\"}"
  line="${line%\'}"; line="${line#\'}"
  printf '%s' "$line"
}

[[ -f "$DEPLOY_DIR/deploy/.env.migrate" ]] || die "$DEPLOY_DIR/deploy/.env.migrate not found"
DB_URL="$(env_value "$DEPLOY_DIR/deploy/.env.migrate" MIGRATION_DATABASE_URL)"
[[ -n "$DB_URL" ]] || die "MIGRATION_DATABASE_URL is empty in deploy/.env.migrate"
STORAGE_DRIVER="$(env_value "$DEPLOY_DIR/deploy/.env.production" STORAGE_DRIVER)"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ME="$(id -u):$(id -g)"

# 1. Database: the repository's backup script, in a client container that can reach the `db` service.
log "database dump"
docker run --rm --network "$NETWORK" --user "$ME" -e HOME=/tmp \
  -v "$DEPLOY_DIR/scripts/db:/scripts:ro" -v "$BACKUP_DIR:/backups" \
  "$BACKUP_PG_IMAGE" bash /scripts/backup.sh "$DB_URL" /backups

# 2-3. Volumes, read-only, copied as the deploy user's files (the containers write them as other users).
archive_volume() {
  local volume="${PROJECT}_$1" name="$2"
  docker volume inspect "$volume" >/dev/null 2>&1 || { log "volume $volume not found; skipped"; return 0; }
  log "archive $volume"
  docker run --rm -v "$volume:/data:ro" -v "$BACKUP_DIR:/out" alpine:3 \
    sh -c "tar czf /out/$name-$STAMP.tar.gz -C /data . && chown $ME /out/$name-$STAMP.tar.gz"
}
if [[ "$STORAGE_DRIVER" == s3 ]]; then
  log "STORAGE_DRIVER=s3: uploads live in the bucket (enable versioning or replication there); skipped"
else
  archive_volume uploads uploads
fi
if docker volume inspect "${PROJECT}_caddy_logs" >/dev/null 2>&1; then
  log "mirror the Caddy access logs"
  docker run --rm -v "${PROJECT}_caddy_logs:/data:ro" -v "$BACKUP_DIR:/out" alpine:3 \
    sh -c "rm -rf /out/caddy-logs && cp -a /data /out/caddy-logs && chown -R $ME /out/caddy-logs"
fi

# 4. Off-site copy.
if [[ -n "${BACKUP_RCLONE_REMOTE:-}" ]]; then
  command -v rclone >/dev/null 2>&1 || die "BACKUP_RCLONE_REMOTE is set but rclone is not installed"
  log "copying to $BACKUP_RCLONE_REMOTE"
  # copy, never sync: a file deleted here (local retention, Caddy's log rotation) stays off-site until the
  # remote's own lifecycle rule removes it.
  rclone copy "$BACKUP_DIR" "$BACKUP_RCLONE_REMOTE"
else
  log "warning: BACKUP_RCLONE_REMOTE is not set; backups stay on this server only (not a backup if it dies)"
fi

# 5. Local retention.
find "$BACKUP_DIR" -maxdepth 1 -type f -mtime +"$BACKUP_KEEP_DAYS" -print -delete
log "done ($BACKUP_DIR)"
