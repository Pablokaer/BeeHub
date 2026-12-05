#!/usr/bin/env bash
# Runs once, when the bundled Postgres (docker-compose.prod.yml, profile `db`) starts on an EMPTY data volume
# (/docker-entrypoint-initdb.d). Creates the role split from README "Database connections, roles and shutdown":
#   beehub_migrator  owns the database and the public schema; used only by the migrate service
#   beehub_app       reads and writes rows; used by web and worker
# Passwords come from .env.postgres (BEEHUB_MIGRATOR_PASSWORD, BEEHUB_APP_PASSWORD). The database is
# $POSTGRES_DB. With a managed Postgres, run the README SQL instead; this file is not used.
set -euo pipefail

: "${BEEHUB_MIGRATOR_PASSWORD:?set BEEHUB_MIGRATOR_PASSWORD in .env.postgres}"
: "${BEEHUB_APP_PASSWORD:?set BEEHUB_APP_PASSWORD in .env.postgres}"
DB="${POSTGRES_DB:?}"

# psql variables (:'name') quote the values, so any password character is safe.
psql -v ON_ERROR_STOP=1 --username "${POSTGRES_USER:-postgres}" --dbname "$DB" \
  -v db="$DB" -v migrator_pw="$BEEHUB_MIGRATOR_PASSWORD" -v app_pw="$BEEHUB_APP_PASSWORD" <<'SQL'
CREATE ROLE beehub_migrator LOGIN PASSWORD :'migrator_pw';
CREATE ROLE beehub_app LOGIN PASSWORD :'app_pw' CONNECTION LIMIT 100;

ALTER DATABASE :"db" OWNER TO beehub_migrator;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO beehub_app;

ALTER SCHEMA public OWNER TO beehub_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO beehub_app;

ALTER DEFAULT PRIVILEGES FOR ROLE beehub_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO beehub_app;
ALTER DEFAULT PRIVILEGES FOR ROLE beehub_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO beehub_app;

ALTER ROLE beehub_app SET statement_timeout = '15s';
ALTER ROLE beehub_app SET idle_in_transaction_session_timeout = '10s';
SQL

echo "init-roles: created beehub_migrator and beehub_app on $DB"
