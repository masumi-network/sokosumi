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
