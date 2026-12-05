#!/usr/bin/env bash
# Deploys one release of BeeHub on the VPS with deploy/docker-compose.prod.yml. Run it on the server, as the
# deploy user, from the deploy directory's copy (the Deploy workflow does this over SSH; docs/deploy/vps.md).
#
#   scripts/deploy/deploy.sh [options] <tag>      deploy sha-<short> (all three images share the tag)
#   scripts/deploy/deploy.sh --rollback           go back to the previously deployed tag (no migration)
#
# Steps: 1. log in to GHCR (only with --registry-token-stdin) 2. pull the tag 3. run the migrate service
# 4. `up -d --wait` 5. check that /api/health/ready answers 200 with the expected version (images without a
# `version` field: status only) 6. record the tag. If step 4 or 5 fails, the previous tag is started again
# (without its migrate image: migrations are forward-only, docs/deploy.md "Rollback") and the script exits 1.
# A failed pull or migration changes nothing that runs, so there is nothing to roll back.
#
# Options:
#   --registry-token-stdin  read a GHCR token (read:packages) from stdin and log in as $GHCR_USER for the pull
#                           only, in a throwaway Docker config. Without it the pull uses the existing Docker
#                           login (`docker login ghcr.io` once with a read-only PAT), or public packages.
#   --skip-migrate          do not run the migrate service (rollbacks, a redeploy of the same tag)
#   --rollback              deploy the tag recorded in state/previous-tag, with --skip-migrate
#
# Environment: DEPLOY_DIR (default: two levels above this script), ENV_FILE (default
# $DEPLOY_DIR/deploy/.env.production), STATE_DIR (default $DEPLOY_DIR/state), WAIT_TIMEOUT (seconds for
# `up --wait`, default 300), READY_TIMEOUT (seconds for the readiness check, default 120), GHCR_USER.
#
# State (STATE_DIR): current-tag, previous-tag and deploy-history.log (one line per attempt, UTC).
set -euo pipefail

usage() { sed -n '2,25p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
log() { printf '%s deploy: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "error: $*" >&2; exit 1; }

TAG=""
SKIP_MIGRATE=""
ROLLBACK=""
TOKEN_STDIN=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --registry-token-stdin) TOKEN_STDIN=1 ;;
    --skip-migrate) SKIP_MIGRATE=1 ;;
    --rollback) ROLLBACK=1; SKIP_MIGRATE=1 ;;
    -h | --help) usage; exit 0 ;;
    -*) usage >&2; die "unknown option $1" ;;
    *) [[ -z "$TAG" ]] || die "expected one tag, got '$TAG' and '$1'"; TAG="$1" ;;
  esac
  shift
done

DEPLOY_DIR="${DEPLOY_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
COMPOSE_FILE="$DEPLOY_DIR/deploy/docker-compose.prod.yml"
ENV_FILE="${ENV_FILE:-$DEPLOY_DIR/deploy/.env.production}"
STATE_DIR="${STATE_DIR:-$DEPLOY_DIR/state}"
WAIT_TIMEOUT="${WAIT_TIMEOUT:-300}"
READY_TIMEOUT="${READY_TIMEOUT:-120}"

[[ -f "$COMPOSE_FILE" ]] || die "$COMPOSE_FILE not found (set DEPLOY_DIR)"
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found: create it from deploy/.env.production.example"
[[ -n "$SKIP_MIGRATE" || -f "$DEPLOY_DIR/deploy/.env.migrate" ]] || die "$DEPLOY_DIR/deploy/.env.migrate not found: create it from deploy/.env.migrate.example"
command -v docker >/dev/null 2>&1 || die "docker not found"
docker compose version >/dev/null 2>&1 || die "the Docker Compose plugin is not installed"
mkdir -p "$STATE_DIR"

# Secrets files must not be readable by other users of the server.
for f in "$ENV_FILE" "$DEPLOY_DIR/deploy/.env.migrate" "$DEPLOY_DIR/deploy/.env.postgres"; do
  if [[ -f "$f" ]] && [[ "$(stat -c '%a' "$f" 2>/dev/null || echo 600)" =~ [1-7]$ ]]; then
    log "warning: $f is readable by other users; run: chmod 600 $f"
  fi
done

# One deploy at a time (a manual run and the workflow could overlap).
exec 9>"$STATE_DIR/deploy.lock"
flock -n 9 || die "another deploy is running (lock $STATE_DIR/deploy.lock)"

CURRENT="$(cat "$STATE_DIR/current-tag" 2>/dev/null || true)"
PREVIOUS="$(cat "$STATE_DIR/previous-tag" 2>/dev/null || true)"

if [[ -n "$ROLLBACK" ]]; then
  [[ -z "$TAG" ]] || die "--rollback takes no tag"
  [[ -n "$PREVIOUS" ]] || die "no previous tag recorded in $STATE_DIR/previous-tag; run deploy.sh --skip-migrate <tag> with a known good tag"
  TAG="$PREVIOUS"
fi
[[ -n "$TAG" ]] || { usage >&2; die "missing the tag to deploy (e.g. sha-abc1234)"; }
# Docker tag grammar; `latest` is refused because it moves and would make rollback meaningless.
[[ "$TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid image tag '$TAG'"
[[ "$TAG" != latest ]] || die "deploy an immutable sha- tag, not latest"
# The version /api/health/ready must report: the short sha of a sha-<hex> tag (Dockerfile ARG GIT_SHA).
EXPECTED_VERSION=""
if [[ "$TAG" =~ ^sha-([0-9a-f]{7,40})$ ]]; then EXPECTED_VERSION="${BASH_REMATCH[1]}"; fi

# Every compose call names the tag explicitly; the shell value wins over the env file.
compose_at() {
  local tag="$1"
  shift
  IMAGE_TAG="$tag" docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

# The profiles from the env file (`db` for the bundled Postgres) plus `migrate`, for the pull and the migration.
# Passed as COMPOSE_PROFILES, because a --profile flag replaces the env file's profiles instead of adding to
# them on some Compose versions, which would leave the bundled Postgres out.
BASE_PROFILES="${COMPOSE_PROFILES-$(sed -n 's/^COMPOSE_PROFILES=//p' "$ENV_FILE" | tail -n 1)}"
MIGRATE_PROFILES="${BASE_PROFILES:+$BASE_PROFILES,}migrate"
compose_migrate() { COMPOSE_PROFILES="$MIGRATE_PROFILES" compose_at "$@"; }

record() { printf '%s %s %s (previous: %s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "${3:-none}" >> "$STATE_DIR/deploy-history.log"; }

# Readiness, from inside the new web container (works before DNS and TLS are in place). Exit codes:
# 0 ready with the expected version (or no version field), 1 not ready yet, 2 ready with another version.
# shellcheck disable=SC2016 # JavaScript, not shell: ${...} are template literals
READY_JS='
const want = process.argv[1] || "";
fetch("http://localhost:3000/api/health/ready", { cache: "no-store" }).then(async (r) => {
  const body = await r.json().catch(() => ({}));
  if (r.status !== 200 || body.status !== "ok") { console.log(`not ready: HTTP ${r.status} ${JSON.stringify(body)}`); process.exit(1); }
  const version = typeof body.version === "string" ? body.version : "";
  if (!version) { console.log("ready (this build reports no version: status checked only)"); process.exit(0); }
  if (want && version !== want) { console.log(`ready but serving version ${version}, expected ${want}`); process.exit(2); }
  console.log(`ready, version ${version}`); process.exit(0);
}).catch((e) => { console.log(`not ready: ${e.message}`); process.exit(1); });'

wait_ready() {
  local tag="$1" want="$2" deadline=$((SECONDS + READY_TIMEOUT)) out code
  while :; do
    code=0
    out="$(compose_at "$tag" exec -T web node -e "$READY_JS" "$want" 2>&1)" || code=$?
    log "readiness: $out"
    [[ $code -eq 0 ]] && return 0
    [[ $code -eq 2 ]] && return 1
    ((SECONDS < deadline)) || return 1
    sleep 5
  done
}

start_release() {
  local tag="$1"
  compose_at "$tag" up -d --wait --wait-timeout "$WAIT_TIMEOUT" --remove-orphans
}

rollback() {
  if [[ -z "$CURRENT" || "$CURRENT" == "$TAG" ]]; then
    log "no earlier release to roll back to (first deploy, or a redeploy of the same tag); the stack is left as is"
    return 1
  fi
  log "rolling back to $CURRENT (its migrate image is not run: migrations are forward-only)"
  local want=""
  if [[ "$CURRENT" =~ ^sha-([0-9a-f]{7,40})$ ]]; then want="${BASH_REMATCH[1]}"; fi
  if start_release "$CURRENT" && wait_ready "$CURRENT" "$want"; then
    record rolled-back-to "$CURRENT" "$TAG"
    log "rolled back to $CURRENT"
    return 0
  fi
  record rollback-failed "$CURRENT" "$TAG"
  log "ROLLBACK FAILED: inspect with: docker compose -f $COMPOSE_FILE --env-file $ENV_FILE ps / logs"
  return 1
}

log "deploying $TAG (currently ${CURRENT:-nothing recorded})"

# 1-2. Log in (optional) and pull every image of the release before anything changes.
if [[ -n "$TOKEN_STDIN" ]]; then
  : "${GHCR_USER:?set GHCR_USER with --registry-token-stdin}"
  GHCR_TOKEN="$(head -n 1)"
  [[ -n "$GHCR_TOKEN" ]] || die "--registry-token-stdin: no token on stdin"
  # A throwaway Docker config: the short-lived token is never stored in ~/.docker. CLI plugins (compose)
  # installed from the Docker apt repository live in /usr/libexec/docker/cli-plugins and are still found.
  PULL_CONFIG="$(mktemp -d)"
  trap 'rm -rf "$PULL_CONFIG"' EXIT
  printf '%s' "$GHCR_TOKEN" | DOCKER_CONFIG="$PULL_CONFIG" docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null
  unset GHCR_TOKEN
  log "logged in to ghcr.io as $GHCR_USER for this pull"
  DOCKER_CONFIG="$PULL_CONFIG" compose_migrate "$TAG" pull --quiet || die "pull of $TAG failed; nothing changed"
  DOCKER_CONFIG="$PULL_CONFIG" docker logout ghcr.io >/dev/null 2>&1 || true
else
  compose_migrate "$TAG" pull --quiet || die "pull of $TAG failed; nothing changed"
fi
log "pulled $TAG"

# 3. Migrate with the release's migrate image (starts the bundled Postgres first when the db profile is on).
if [[ -z "$SKIP_MIGRATE" ]]; then
  log "running migrations"
  if ! compose_migrate "$TAG" run --rm migrate; then
    record migrate-failed "$TAG" "$CURRENT"
    die "migration failed; the running release ($CURRENT) is unchanged. A half-applied migration makes readiness report migrations: pending: fix forward (docs/deploy.md)"
  fi
else
  log "skipping migrations"
fi

# 4-5. Start the release, wait for the health checks, then check readiness and the version.
if start_release "$TAG" && wait_ready "$TAG" "$EXPECTED_VERSION"; then
  # Caddy does not notice a changed Caddyfile on its own (bind mount); reloading is a no-op otherwise.
  compose_at "$TAG" exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 \
    || log "warning: caddy reload failed; check: docker compose ... logs caddy"
  # 6. Record the tag.
  # After --rollback the two tags swap, so a second --rollback returns to the release just left.
  if [[ "$CURRENT" != "$TAG" ]]; then
    if [[ -n "$CURRENT" ]]; then printf '%s\n' "$CURRENT" > "$STATE_DIR/previous-tag"; fi
    printf '%s\n' "$TAG" > "$STATE_DIR/current-tag"
  fi
  if [[ -n "$ROLLBACK" ]]; then record rolled-back-to "$TAG" "$CURRENT"; else record deployed "$TAG" "$CURRENT"; fi
  log "deployed $TAG"
  exit 0
fi

record failed "$TAG" "$CURRENT"
log "release $TAG failed its health checks"
compose_at "$TAG" ps || true
compose_at "$TAG" logs --tail 50 web worker || true
rollback || true
exit 1
