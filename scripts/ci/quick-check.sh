#!/usr/bin/env bash
# The check to run before a pull request is ready: the steps that catch most
# real CI failures, for the changes since the merge base with origin/main.
# CI stays the full gate. What this leaves to CI is in docs/agents/testing.md.
#
# Usage: pnpm check:pr [base-commit]
# PostgreSQL runs in Docker, or without Docker in a temporary server from
# Homebrew's postgresql@17 and pgvector.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
base=$(git merge-base "${1:-origin/main}" HEAD) || exit 1
logs=$(mktemp -d "${TMPDIR:-/tmp}/check-pr.XXXXXX")
container="check-pr-$$"
pgdata="$logs/pgdata" # the temporary server's, never an existing one
pgbin=""
no_postgres=""
if ! command -v docker >/dev/null; then
  prefix=$(brew --prefix postgresql@17 2>/dev/null)
  if [ -x "$prefix/bin/pg_ctl" ] &&
    [ -f "$("$prefix/bin/pg_config" --sharedir)/extension/vector.control" ]; then
    pgbin="$prefix/bin"
  else
    no_postgres="No Docker, and no Homebrew postgresql@17 with pgvector. Run pnpm check:pr:instabox, or brew install postgresql@17 pgvector."
  fi
fi
# `postgres` is mostly one long file. On a Linux machine of its own (CI is set)
# keep two cores for it; elsewhere the suites limit themselves to half the cores.
# An affinity, not VITEST_MAX_WORKERS: Turbo drops that, and letting it through
# changes every cache key.
units_on=""
if [ -n "${CI:-}" ] && command -v taskset >/dev/null && [ "$(nproc)" -gt 2 ]; then
  units_on="taskset -c 0-$(($(nproc) - 3))"
fi
# instabox sets these; the migration tools refuse a changed certificate store.
unset NODE_EXTRA_CA_CERTS SSL_CERT_FILE SSL_CERT_DIR CURL_CA_BUNDLE REQUESTS_CA_BUNDLE
cleanup() {
  if [ -z "$pgbin" ]; then
    docker rm -fv "$container" >/dev/null 2>&1
  else
    [ ! -f "$pgdata/postmaster.pid" ] ||
      "$pgbin/pg_ctl" -D "$pgdata" -m immediate stop >/dev/null
    rm -rf "$pgdata"
  fi
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

step() { # step NAME COMMAND...: log it, time it, record and return the result
  local name=$1 start=$SECONDS result=ok
  shift
  "$@" >"$logs/$name.log" 2>&1 </dev/null || result=FAILED
  printf '%-10s %-6s %4ss  %s\n' "$name" "$result" $((SECONDS - start)) \
    "$logs/$name.log" | tee -a "$logs/summary"
  [ "$result" = ok ]
}

failed=0
finish() { # finish NAME PID: a killed background step leaves no summary line
  wait "$2" && return
  failed=1
  grep -q "^$1 " "$logs/summary" || echo "$1 FAILED: it ended without a result"
}

guards() {
  pnpm check && EFFECT_BASELINE_BASE_REF=$base \
    CONVENTION_BASELINE_REQUIRE_BASE=1 pnpm test:scripts
}

units() {
  # Turbo replays packages the change does not reach. One suite at a time: each
  # already fills its workers, and two of them beside PostgreSQL need over 16 GB.
  WEB_TESTS_CHANGED_SINCE=$base $units_on pnpm exec turbo run test:ci \
    --concurrency=1 --continue --output-logs=new-only
}

# As in ci.yml "Start PostgreSQL", which says why.
pg_lock_flags="-c max_pred_locks_per_transaction=1024 -c max_pred_locks_per_relation=31"

start_docker_postgres() {
  local port
  docker run -d --name "$container" -p 127.0.0.1::5432 \
    --tmpfs /var/lib/postgresql/data:rw,size=3g -e POSTGRES_USER=user \
    -e POSTGRES_PASSWORD=password -e POSTGRES_DB=sokosumi \
    pgvector/pgvector:pg17 -c jit=off -c fsync=off $pg_lock_flags || return 1
  port=$(docker port "$container" 5432/tcp | head -n1) || return 1
  for _ in {1..60}; do
    docker exec "$container" pg_isready -h 127.0.0.1 -U user && break
    sleep 1
  done
  export DATABASE_URL="postgresql://user:password@localhost:${port##*:}/sokosumi"
}

# The same database as the Docker image, on a free port. TCP only: a socket path
# under TMPDIR can be too long. 127.0.0.1, not localhost, which can reach
# another server on ::1.
start_local_postgres() {
  local port
  port=$(node -e 's = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })') || return 1
  # Without LC_ALL, macOS PostgreSQL can refuse to start.
  LC_ALL=en_US.UTF-8 "$pgbin/initdb" -D "$pgdata" -U user -E UTF8 \
    --auth=scram-sha-256 --pwfile=<(echo password) || return 1
  LC_ALL=en_US.UTF-8 "$pgbin/pg_ctl" -D "$pgdata" -w -l "$logs/postgres-server.log" \
    -o "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories= -c jit=off -c fsync=off $pg_lock_flags" \
    start || return 1
  PGPASSWORD=password "$pgbin/createdb" -h 127.0.0.1 -p "$port" -U user sokosumi || return 1
  export DATABASE_URL="postgresql://user:password@127.0.0.1:$port/sokosumi"
}

postgres() {
  local files=() file workers=2
  if $every_postgres_test; then
    files=(.postgres.test.ts) # either can break any query
    workers=100%
  else
    while IFS= read -r file; do files+=("$file"); done \
      < <(node scripts/ci/core-near-tests.mjs "$base" || echo selection-failed)
    [ ${#files[@]} -gt 0 ] || { echo "No Core PostgreSQL test near the change."; return 0; }
  fi
  printf '%s\n' "${files[@]}"
  if [ -n "$no_postgres" ]; then
    echo "$no_postgres"
    return 1
  elif [ -n "$pgbin" ]; then
    start_local_postgres || return 1
  else
    start_docker_postgres || return 1
  fi
  export DATABASE_URL_UNPOOLED=$DATABASE_URL DATABASE_SCHEMA_SHARED=shared \
    DATABASE_SCHEMA_MAINNET=mainnet DATABASE_SCHEMA_PREPROD=preprod
  pnpm --filter @sokosumi/database prisma:apply-baselines "$DATABASE_URL" || return 1
  # PARITY_SQL also compares recorded SQL, the `SQL parity` job in CI.
  PARITY_SQL=1 RUN_DATABASE_INTEGRATION_TESTS=true \
    POSTGRES_TEST_DATABASE_PER_WORKER=true SPLIT_LAYOUT_RUN=must-pass \
    NODE_OPTIONS=--throw-deprecation pnpm --filter @sokosumi/core exec \
    vitest run --passWithNoTests=false --maxWorkers="$workers" "${files[@]}"
}

every_postgres_test=false
if { git diff --name-only "$base" && git ls-files --others --exclude-standard; } |
  grep -qE '^(pnpm-lock\.yaml|packages/database/prisma/)'; then
  every_postgres_test=true
fi

echo "Changes since $base. Logs: $logs"
[ -z "$no_postgres" ] || echo "$no_postgres"
step build pnpm exec turbo run build prisma:generate \
  --filter='@sokosumi/core^...' --filter='web^...' --output-logs=errors-only || failed=1
$every_postgres_test || step postgres postgres &
postgres_pid=$!
step guards guards &
guards_pid=$!
step typecheck pnpm typecheck || failed=1
step units units || failed=1
finish postgres "$postgres_pid"
finish guards "$guards_pid"
if $every_postgres_test; then # needs the whole machine
  step postgres postgres || failed=1
fi
echo "Total ${SECONDS}s"
grep FAILED "$logs/summary"
[ -z "$no_postgres" ] || echo "$no_postgres"
exit "$failed"
