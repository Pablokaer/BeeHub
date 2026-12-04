#!/usr/bin/env bash
# Takes a logical backup of one database with pg_dump (custom format, compressed).
# Writes <output-dir>/<database>-<UTC timestamp>.dump and a .sha256 file next to it.
# See docs/ops/backup-restore-runbook.md.
set -euo pipefail
USAGE="scripts/db/backup.sh <database-url> [output-dir (default ./backups)]"
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ $# -ge 1 && $# -le 2 ]] || usage_error "expected a database URL and an optional output directory"
URL="$(normalize_url "$1")"
OUT_DIR="${2:-./backups}"
require_tools pg_dump psql

DB_NAME="$(printf '%s' "${URL%%\?*}" | sed -E 's#.*/##')"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$OUT_DIR"
FILE="$OUT_DIR/$DB_NAME-$STAMP.dump"

echo "Backing up $(redact_url "$URL")"
echo "  server:  $(psql_query "$URL" "SHOW server_version")"
echo "  pg_dump: $(pg_dump --version)"
START="$(now_seconds)"
# --no-owner/--no-privileges: the dump restores under whatever role runs the restore,
# which is what a managed instance or a scratch database needs.
trap 'rm -f "$FILE.partial"' EXIT # leaves no half-written dump behind on failure
pg_dump --dbname="$URL" --format=custom --no-owner --no-privileges --file="$FILE.partial"
mv "$FILE.partial" "$FILE"
HASH="$(sha256_of "$FILE")"
printf '%s  %s\n' "$HASH" "$(basename "$FILE")" > "$FILE.sha256"

echo "Wrote $FILE ($(wc -c < "$FILE" | tr -d ' ') bytes, sha256 $HASH) in $(( $(now_seconds) - START ))s"
