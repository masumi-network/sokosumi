#!/usr/bin/env bash
set -euo pipefail

if [ "${GITHUB_EVENT_NAME:-}" = pull_request ]; then
  if [ "$(git rev-parse HEAD)" != "$GITHUB_SHA" ] || ! git rev-parse --verify --quiet "HEAD^2" >/dev/null; then
    echo "::error::HEAD is not the pull request merge commit $GITHUB_SHA with both parents fetched, so HEAD^1 is not the base branch."
    exit 1
  fi
  base="HEAD^1"
elif [ "${GITHUB_EVENT_NAME:-}" = merge_group ]; then
  base="${MERGE_GROUP_BASE_SHA:?Merge group base SHA is required}"
  # A depth-2 checkout can already have the base commit.
  if ! git rev-parse --verify --quiet "${base}^{commit}" >/dev/null; then
    git -c http.version=HTTP/1.1 fetch --no-tags --depth=1 origin "$base"
  fi
else
  branch="${DEFAULT_BRANCH:-main}"
  base="origin/$branch"
  refspec="+refs/heads/$branch:refs/remotes/$base"
  notice=""
  if [ -n "${GITHUB_EVENT_NAME:-}" ]; then
    git fetch --no-tags --depth=1 origin "$refspec"
    notice="::notice::"
  else
    git fetch --no-tags origin "$refspec"
  fi
  echo "${notice}Compared with $base. If this branch is behind it, its newer folders show as removed. Merge it first."
fi

MIGRATION_ORDER_BASE_REF="$base" pnpm --filter @sokosumi/database --fail-if-no-match exec vitest run --passWithNoTests=false src/helpers/migration-prefix-order.test.ts src/helpers/migration-prefix-uniqueness.test.ts src/helpers/migration-lock-timeout.test.ts
