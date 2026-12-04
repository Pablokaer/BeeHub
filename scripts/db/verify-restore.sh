#!/usr/bin/env bash
# Checks that a restored database is usable by the app:
#   - Postgres 16 or newer, with the citext and pg_trgm extensions;
#   - no failed Prisma migration, and the applied migrations compared with prisma/migrations;
#   - exact row counts for every table, compared with a source database when one is given.
# Comparing with a source is exact only if the source hasn't changed since the backup
# (for example a quiesced staging database, or a second restore of the same dump).
# Exits non-zero on the first failed check.
set -euo pipefail
USAGE="scripts/db/verify-restore.sh <restored-database-url> [source-database-url]"
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

[[ $# -ge 1 && $# -le 2 ]] || usage_error "expected the restored database URL and an optional source database URL"
URL="$(normalize_url "$1")"
SOURCE="${2:+$(normalize_url "$2")}"
require_tools psql
MIGRATIONS_DIR="$(dirname "${BASH_SOURCE[0]}")/../../prisma/migrations"

# Exact count of every table in the public schema, one "table|rows" line each.
COUNTS_SQL="SELECT table_name || '|' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
  FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"

echo "Verifying $(redact_url "$URL")"
FAILED=0
fail() { echo "  FAIL  $*"; FAILED=1; }
ok() { echo "  ok    $*"; }
warn() { echo "  warn  $*"; }

VERSION="$(psql_query "$URL" "SHOW server_version_num")"
if (( VERSION >= 160000 )); then ok "Postgres $(psql_query "$URL" "SHOW server_version")"; else fail "Postgres 16 or newer is required (found $VERSION)"; fi

for ext in citext pg_trgm; do
  if [[ "$(psql_query "$URL" "SELECT count(*) FROM pg_extension WHERE extname = '$ext'")" == "1" ]]; then ok "extension $ext"; else fail "extension $ext is missing"; fi
done

if [[ "$(psql_query "$URL" "SELECT to_regclass('public._prisma_migrations') IS NOT NULL")" != "t" ]]; then
  fail "no _prisma_migrations table: this doesn't look like an app database"
else
  BROKEN="$(psql_query "$URL" "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL")"
  if [[ "$BROKEN" == "0" ]]; then ok "no failed migrations"; else fail "$BROKEN migration(s) started but never finished"; fi
  APPLIED="$(psql_query "$URL" "SELECT DISTINCT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY 1")"
  if [[ -d "$MIGRATIONS_DIR" ]]; then
    IN_REPO="$(find "$MIGRATIONS_DIR" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | LC_ALL=C sort)"
    APPLIED_SORTED="$(printf '%s\n' "$APPLIED" | LC_ALL=C sort)"
    if [[ "$APPLIED_SORTED" == "$IN_REPO" ]]; then ok "$(printf '%s\n' "$APPLIED" | grep -c .) migrations, matching prisma/migrations"
    else
      MISSING="$(comm -13 <(printf '%s\n' "$APPLIED_SORTED") <(printf '%s\n' "$IN_REPO") | tr '\n' ' ')"
      EXTRA="$(comm -23 <(printf '%s\n' "$APPLIED_SORTED") <(printf '%s\n' "$IN_REPO") | tr '\n' ' ')"
      if [[ -n "${MISSING// }" ]]; then warn "not applied yet (older backup? run prisma migrate deploy before serving traffic): $MISSING"; fi
      if [[ -n "${EXTRA// }" ]]; then warn "applied but not in this checkout (backup newer than the code?): $EXTRA"; fi
    fi
  fi
fi

COUNTS="$(psql_query "$URL" "$COUNTS_SQL")"
TABLES="$(printf '%s\n' "$COUNTS" | grep -c . || true)"
ROWS="$(printf '%s\n' "$COUNTS" | awk -F'|' '{ s += $2 } END { print s + 0 }')"
if (( TABLES > 1 )); then ok "$TABLES tables, $ROWS rows"; else fail "only $TABLES table(s) restored"; fi

if [[ -n "$SOURCE" ]]; then
  SOURCE_COUNTS="$(psql_query "$SOURCE" "$COUNTS_SQL")"
  if [[ "$COUNTS" == "$SOURCE_COUNTS" ]]; then ok "row counts match $(redact_url "$SOURCE")"
  else
    fail "row counts differ from $(redact_url "$SOURCE") (source < >restored):"
    diff <(printf '%s\n' "$SOURCE_COUNTS") <(printf '%s\n' "$COUNTS") | grep '^[<>]' | sed 's/^/          /' || true
  fi
fi

if (( FAILED )); then echo "RESTORE VERIFICATION FAILED"; exit 1; fi
echo "RESTORE VERIFIED"
