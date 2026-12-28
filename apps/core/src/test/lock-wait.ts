import { Client } from "pg";

/**
 * Until a backend waits for a lock that `blockerPid` holds, by
 * `pg_blocking_pids`, so a lock wait elsewhere in the database never counts.
 * Resolves with the waiting backend's pid.
 */
export async function untilBlockedBy(blockerPid: number): Promise<number> {
  const observer = new Client({ connectionString: process.env.DATABASE_URL });
  await observer.connect();
  try {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const { rows } = await observer.query<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) LIMIT 1",
        [blockerPid],
      );
      if (rows[0]) return rows[0].pid;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No backend waited for a lock held by ${blockerPid}`);
  } finally {
    await observer.end();
  }
}

/**
 * Until exactly `count` backends queue behind `blockerPid`, all of them running
 * `statement`. The second waiter on a row waits for the first, not for the
 * blocker, so the queue is followed. A foreign-key check waits on the same row
 * but runs an INSERT, so it never passes for the lock under test.
 */
export async function untilAllWaitOn(
  blockerPid: number,
  statement: RegExp,
  count: number,
): Promise<void> {
  const observer = new Client({ connectionString: process.env.DATABASE_URL });
  await observer.connect();
  try {
    let waiting: string[] = [];
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const { rows } = await observer.query<{ query: string }>(
        `WITH RECURSIVE "queue" AS (
           SELECT $1::int AS "pid"
           UNION
           SELECT "activity"."pid"
           FROM pg_stat_activity AS "activity"
           JOIN "queue" ON "queue"."pid" = ANY(pg_blocking_pids("activity"."pid"))
         )
         SELECT "query" FROM pg_stat_activity
         JOIN "queue" USING ("pid") WHERE "pid" <> $1::int`,
        [blockerPid],
      );
      waiting = rows.map((row) => row.query);
      if (
        waiting.length === count &&
        waiting.every((query) => statement.test(query))
      ) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(
      `Expected ${count} backends to wait on ${statement}, found: ${waiting.join(" | ") || "none"}`,
    );
  } finally {
    await observer.end();
  }
}

/** The backend pid of an open transaction, for `untilBlockedBy`. */
export async function backendPid(tx: {
  $queryRaw<T>(query: TemplateStringsArray): Promise<T>;
}): Promise<number> {
  const rows = await tx.$queryRaw<
    Array<{ pid: number }>
  >`SELECT pg_backend_pid() AS pid`;
  const pid = rows[0]?.pid;
  if (pid === undefined) throw new Error("pg_backend_pid() returned no row");
  return pid;
}
