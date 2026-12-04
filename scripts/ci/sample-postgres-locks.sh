#!/usr/bin/env bash
set -euo pipefail

snapshot=$1
shift
peak=-1

# Keep the peak in a single file so lock evidence survives the clients closing.
# Read all worker databases and omit locks held by the sampling session itself.
"$@" -X -qAt -F $'\t' -v ON_ERROR_STOP=1 <<'SQL' |
WITH lock_counts AS (
  SELECT database, locktype, mode, relation, count(*) AS count
  FROM pg_locks
  WHERE pid IS DISTINCT FROM pg_backend_pid()
  GROUP BY database, locktype, mode, relation
)
SELECT COALESCE(sum(count), 0), jsonb_build_object(
  'sampled_at', clock_timestamp(),
  'max_locks_per_transaction', current_setting('max_locks_per_transaction')::int,
  'max_pred_locks_per_transaction', current_setting('max_pred_locks_per_transaction')::int,
  'lock_count', COALESCE(sum(count), 0),
  'locks', COALESCE(jsonb_agg(lock_counts ORDER BY count DESC, database, locktype, mode, relation), '[]'::jsonb)
)
FROM lock_counts
\watch 1
SQL
while IFS=$'\t' read -r count sample; do
  [[ "$count" =~ ^[0-9]+$ ]] || continue
  if (( count > peak )); then
    peak=$count
    printf '%s\n' "$sample" > "$snapshot.tmp"
    mv -f "$snapshot.tmp" "$snapshot"
  fi
done
