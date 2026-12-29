#!/usr/bin/env bash
# The check to run before a pull request is ready: the steps that catch most
# real CI failures, for the changes since the merge base with origin/main.
# CI stays the full gate. What this leaves to CI is in docs/agents/testing.md.
#
# Usage: pnpm check:pr [base-commit]   (needs Docker for PostgreSQL)
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
base=$(git merge-base "${1:-origin/main}" HEAD) || exit 1
logs=$(mktemp -d "${TMPDIR:-/tmp}/check-pr.XXXXXX")
container="check-pr-$$"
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
trap 'docker rm -fv "$container" >/dev/null 2>&1' EXIT
trap 'exit 130' INT TERM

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

postgres() {
  local files=() file port workers=2
  if $every_postgres_test; then
    files=(.postgres.test.ts) # either can break any query
    workers=100%
  else
    while IFS= read -r file; do files+=("$file"); done \
      < <(node scripts/ci/core-near-tests.mjs "$base" || echo selection-failed)
    [ ${#files[@]} -gt 0 ] || { echo "No Core PostgreSQL test near the change."; return 0; }
  fi
  printf '%s\n' "${files[@]}"
  docker run -d --name "$container" -p 127.0.0.1::5432 \
    --tmpfs /var/lib/postgresql/data:rw,size=3g -e POSTGRES_USER=user \
    -e POSTGRES_PASSWORD=password -e POSTGRES_DB=sokosumi \
    pgvector/pgvector:pg17 -c jit=off -c fsync=off || return 1
  port=$(docker port "$container" 5432/tcp | head -n1) || return 1
  for _ in {1..60}; do
    docker exec "$container" pg_isready -h 127.0.0.1 -U user && break
    sleep 1
  done
  export DATABASE_URL="postgresql://user:password@localhost:${port##*:}/sokosumi"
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
exit "$failed"
