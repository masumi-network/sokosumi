#!/usr/bin/env bash
# Runs quick-check.sh for the committed changes on a new instabox machine and
# deletes the machine after. Needs the instabox CLI, signed in, and a snapshot
# with this repository in ~/sokosumi and Node in ~/env.sh. Its Turbo cache decides
# the time: about 4 minutes when it is recent, 18 when nothing matches.
#
# Usage: pnpm check:pr:instabox [base-commit]
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain)" ]; then
  echo "Commit your changes first: only commits reach the machine." >&2
  exit 1
fi
git fetch -q origin main # the snapshot can be ahead of this clone
base=$(git merge-base "${1:-origin/main}" HEAD)
box="check-pr-$(git rev-parse --short HEAD)-$$"
bundle=$(mktemp)
logs_pid=""
cleanup() {
  [ -z "$logs_pid" ] || kill "$logs_pid" 2>/dev/null || true
  rm -f "$bundle"
  instabox rm --yes "$box" >/dev/null ||
    echo "Could not delete $box; if it exists, it deletes itself within 2 hours." >&2
}
trap cleanup EXIT
trap 'exit 130' INT TERM # without it, a signal skips the EXIT trap

# No credentials reach the machine; it deletes itself if this script is killed.
instabox create --name "$box" --snapshot "${CHECK_PR_SNAPSHOT:-sokosumi-check-pr}" \
  --no-vault --secrets none --delete-after 2h >/dev/null
have=$(instabox exec "$box" -- git -C sokosumi rev-parse HEAD)
git bundle create -q "$bundle" HEAD "^$have"
instabox cp "$bundle" "$box:/data/home/change.bundle" >/dev/null
instabox exec "$box" -- "cd sokosumi && git fetch -q ../change.bundle HEAD &&
  git checkout -qf --detach FETCH_HEAD && . ~/env.sh &&
  rm -rf apps/*/.next/types && # route types of the snapshot's commit, not this one
  pnpm install --frozen-lockfile --prefer-offline >/dev/null"
job=$(instabox exec --background --json "$box" -- \
  "cd sokosumi && . ~/env.sh && bash scripts/ci/quick-check.sh $base || {
    tail -n 60 \$(awk '\$2 == \"FAILED\" { print \$NF }' /data/tmp/check-pr.*/summary); exit 1; }" |
  node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).jobId')
# In the background: bash runs a trap only once a foreground command ends.
instabox jobs logs "$box" "$job" -f &
logs_pid=$!
wait "$logs_pid"
