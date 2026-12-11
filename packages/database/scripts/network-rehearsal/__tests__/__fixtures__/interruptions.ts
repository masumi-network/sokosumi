import { randomInt } from "node:crypto";
import type { Client } from "pg";
export const pidOf = async (db: Client) =>
  (await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]
    .pid;

export async function until(observed: () => Promise<boolean>) {
  const start = performance.now();
  while (!(await observed())) {
    if (performance.now() - start > 10_000)
      throw Error("Server barrier timed out");
  }
}

export async function samplerPolled(admin: Client, database: string) {
  const {
    rows: [{ now }],
  } = await admin.query<{ now: string }>(
    "SELECT pg_catalog.clock_timestamp()::text AS now",
  );
  let firstQueryStart: string | null = null;
  await until(async () => {
    const {
      rows: [row],
    } = await admin.query<{ query_start: string | null }>(
      `SELECT query_start::text FROM pg_catalog.pg_stat_activity
       WHERE datname = $1 AND application_name = 'network-rehearsal-lock-sampler'
         AND query_start >= $2::timestamptz`,
      [database, now],
    );
    if (!row?.query_start) return false;
    firstQueryStart ??= row.query_start;
    return row.query_start !== firstQueryStart;
  });
}

export interface RecordedLockObservation {
  key: string;
  relation: string;
  mode: string;
  granted: boolean;
  wait_event: string | null;
  first: number;
  last: number;
  samples: number;
}

export function lockTableRows(report: string): string[][] {
  const section = report
    .split("## Longest observed locks")[1]
    ?.split("\n## ")[0];
  if (!section) return [];
  const lines = section
    .split("\n")
    .filter((line) => line.startsWith("| ") && line.endsWith(" |"));
  return lines.slice(2).map((line) => line.slice(2, -2).split(" | "));
}

export function interruptionCauses(
  getAdmin: () => Client,
  within: (
    database: string,
    run: (db: Client) => Promise<void>,
  ) => Promise<void>,
) {
  const gone = (pid: number) =>
    until(
      async () =>
        !(
          await getAdmin().query(
            "SELECT FROM pg_stat_activity WHERE pid = $1",
            [pid],
          )
        ).rowCount,
    );

  async function cancel(db: Client) {
    const pid = await pidOf(db);
    const sleeping = db.query("SELECT pg_catalog.pg_sleep(60)").then(
      () => null,
      (error: unknown) => error,
    );
    await until(async () =>
      Boolean(
        (
          await getAdmin().query(
            "SELECT FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'PgSleep'",
            [pid],
          )
        ).rowCount,
      ),
    );
    await getAdmin().query("SELECT pg_cancel_backend($1)", [pid]);
    throw await sleeping;
  }

  const causes = {
    async kill(db: Client, _stage: string) {
      const pid = await pidOf(db);
      await getAdmin().query("SELECT pg_terminate_backend($1)", [pid]);
      await gone(pid);
    },
    cancel,
    async lock_timeout(db: Client) {
      const key = randomInt(1, 0x7fffffff);
      // Advisory locks belong to the database in which they were taken.
      await within(db.database!, async (holder) => {
        await holder.query("SELECT pg_advisory_lock($1)", [key]);
        await db.query("SET lock_timeout = '10ms'");
        await db.query("SELECT pg_advisory_xact_lock($1)", [key]);
      });
    },
    async session_timeout(db: Client, _stage: string) {
      const pid = await pidOf(db);
      await db.query(
        "SET idle_in_transaction_session_timeout = '10ms'; SET idle_session_timeout = '10ms'",
      );
      await gone(pid);
    },
  };

  return { causes, gone, cancel };
}
