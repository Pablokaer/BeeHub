#!/usr/bin/env bash
# Restores a backup made by scripts/db/backup.sh into an EMPTY database.
# It never overwrites data: if the target already has tables, it stops. Create a
# fresh database for every restore (see docs/ops/backup-restore-runbook.md).
set -euo pipefail
USAGE="scripts/db/restore.sh <target-database-url> <dump-file>"
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ $# -eq 2 ]] || usage_error "expected a target database URL and a dump file"
URL="$(normalize_url "$1")"
FILE="$2"
[[ -f "$FILE" ]] || usage_error "dump file not found: $FILE"
require_tools pg_restore psql

if [[ -f "$FILE.sha256" ]]; then
  [[ "$(sha256_of "$FILE")" == "$(cut -d' ' -f1 < "$FILE.sha256")" ]] || die "checksum mismatch for $FILE"
  echo "Checksum OK"
else
  echo "warning: no $FILE.sha256 next to the dump; skipping the checksum check" >&2
fi
pg_restore --list "$FILE" > /dev/null || die "$FILE is not a readable pg_dump archive"

echo "Restoring into $(redact_url "$URL")"
RELATIONS="$(psql_query "$URL" "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r','p','v','m','S') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'")"
[[ "$RELATIONS" == "0" ]] || die "the target database is not empty ($RELATIONS relations); restore into a freshly created database"

START="$(now_seconds)"
# pg_restore writes the archive out as SQL, and psql applies that file in one
# transaction (`-1` only works with -c/-f, not with SQL on stdin), so a failed
# restore leaves the target empty rather than half-filled. Going through a file also
# lets a newer client restore into Postgres 16: pg_restore 17+ emits
# `SET transaction_timeout`, which 16 doesn't know, so that line is dropped there.
SQL="$(mktemp)"
trap 'rm -f "$SQL" "$SQL.filtered"' EXIT
pg_restore --no-owner --no-privileges -f "$SQL" "$FILE" || die "pg_restore could not read $FILE"
if (( $(psql_query "$URL" "SHOW server_version_num") < 170000 )); then
  # grep exits 1 when it keeps no line at all; only 2 and above are errors.
  LC_ALL=C grep -a -v -x -F 'SET transaction_timeout = 0;' "$SQL" > "$SQL.filtered" || (( $? == 1 )) || die "could not filter $SQL"
  mv "$SQL.filtered" "$SQL"
fi
psql -X -q -v ON_ERROR_STOP=1 -1 -d "$URL" -f "$SQL" > /dev/null || die "the restore failed and was rolled back; the target is still empty"
echo "Restored $FILE in $(( $(now_seconds) - START ))s. Next: scripts/db/verify-restore.sh"
