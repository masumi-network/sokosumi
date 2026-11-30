#!/bin/sh
set -eu

if [ -z "${CI:-}" ]; then
  if [ "$1" = turbo ]; then
    export TURBO_CONCURRENCY="${TURBO_CONCURRENCY:-2}"
  fi
  if [ -z "${SOKOSUMI_HEAVY_RUN_ACTIVE:-}" ] && command -v heavy-run >/dev/null 2>&1; then
    export SOKOSUMI_HEAVY_RUN_ACTIVE=1
    exec heavy-run "$@"
  fi
fi

exec "$@"
