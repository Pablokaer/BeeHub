# Shared helpers for the backup, restore and verification scripts. Sourced, not run.
#
# Every script takes its connection URL as an argument. Nothing falls back to
# DATABASE_URL, PGHOST/PGPORT or libpq's localhost:5432 default: the URL must name
# its host, port and database explicitly, so a typo can't point a restore at the
# wrong server.

die() { echo "error: $*" >&2; exit 1; }
usage_error() { echo "error: $1" >&2; echo "usage: $USAGE" >&2; exit 2; }

# Checks that a postgres URL names its host, port and database, and prints it
# without the Prisma-only query parameters (`schema`, `connection_limit`, ...)
# that libpq rejects. Exits 2 on a malformed URL.
normalize_url() {
  local url="$1" re='^postgres(ql)?://([^@/]+@)?([^:/?@]+|\[[^]/]+\]):([0-9]+)/([^?/]+)(\?.*)?$'
  [[ "$url" =~ $re ]] || usage_error "the URL must look like postgresql://user[:password]@host:port/database (host, port and database are required)"
  local base="${url%%\?*}" query="" kept="" param
  [[ "$url" == *\?* ]] && query="${url#*\?}"
  local IFS='&'
  for param in $query; do
    case "${param%%=*}" in
      schema | connection_limit | pool_timeout | pgbouncer | socket_timeout | statement_cache_size) ;;
      *) kept="${kept:+$kept&}$param" ;;
    esac
  done
  printf '%s\n' "$base${kept:+?$kept}"
}

# Prints the URL with its password masked, for logs.
redact_url() { printf '%s\n' "$1" | sed -E 's#^(postgres(ql)?://[^:@/]+):[^@/]*@#\1:***@#'; }

require_tools() {
  local tool
  for tool in "$@"; do command -v "$tool" >/dev/null 2>&1 || die "$tool not found on PATH (install the PostgreSQL client tools, version 16 or newer)"; done
}

# Runs one query and prints unaligned, tuples-only output. psql ignores ~/.psqlrc (-X);
# the carriage returns psql writes on Windows are dropped so outputs compare equal.
psql_query() { psql -X -q -v ON_ERROR_STOP=1 -At -d "$1" -c "$2" | tr -d '\r'; }

sha256_of() {
  # Read from stdin so file names with spaces or backslashes don't change the output.
  if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | cut -d' ' -f1
  else shasum -a 256 < "$1" | cut -d' ' -f1; fi
}

now_seconds() { date +%s; }
