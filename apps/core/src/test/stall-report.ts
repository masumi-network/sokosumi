import { Client, Pool } from "pg";
import { onTestFinished, vi } from "vitest";

// Taken before any `recordStatements` spy, so the report's own statements are never recorded.
const query = Client.prototype.query as (
  this: Client,
  text: string,
) => Promise<{ rows: unknown[] }>;
const now = performance.now.bind(performance);
// Below Vitest's 10 s hook limit; covers connect, both queries and shutdown.
const DIAGNOSTIC_DEADLINE_MS = 6_000;

const ACTIVITY = `
  select pid, state, wait_event_type, wait_event,
         round(extract(epoch from now() - xact_start)::numeric, 1) as xact_age_s,
         round(extract(epoch from now() - query_start)::numeric, 1) as query_age_s,
         left(query, 200) as query
  from pg_stat_activity
  where datname = current_database() and pid <> pg_backend_pid()
  order by pid`;
const WAITING_LOCKS = `
  select w.pid, w.locktype, w.mode, w.relation::regclass::text as relation,
         pg_blocking_pids(w.pid) as held_by
  from pg_locks w
  join pg_stat_activity a on a.pid = w.pid
  where not w.granted and a.datname = current_database()`;

/**
 * Writes one block to stderr when a test is still running after `afterMs` of
 * real time (issue #8915): the step it is at, the pools' counts, and this
 * database's sessions and waiting locks, read through a connection of its own.
 * Never prints bound values, row data or the connection string.
 */
export function watchForStall(label: string, afterMs: number) {
  const step: { reader?: string; texts?: string[] } = {};
  const pools = new Set<Pool>();
  // `query`, not `connect`: `attachDatabasePool` replaces `connect` on Core's pool instance.
  const poolQuery = Pool.prototype.query;
  const spy = vi.spyOn(Pool.prototype, "query").mockImplementation(function (
    this: Pool,
    ...args: unknown[]
  ) {
    pools.add(this);
    return (poolQuery as (...a: unknown[]) => unknown).apply(this, args);
  } as never);
  const armedAt = now();
  let report: Promise<void> | undefined;
  const timer = setTimeout(() => {
    report = writeReport(
      label,
      afterMs,
      Math.round(now() - armedAt),
      step,
      pools,
    );
  }, afterMs);
  timer.unref();
  onTestFinished(async () => {
    clearTimeout(timer);
    spy.mockRestore();
    await report;
  });
  return {
    /** The reader now running, and the recorder's statement texts when there is one. */
    at(reader: string, texts?: string[]) {
      step.reader = reader;
      step.texts = texts;
    },
  };
}

function writeReport(
  label: string,
  afterMs: number,
  elapsedMs: number,
  step: { reader?: string; texts?: string[] },
  pools: Set<Pool>,
): Promise<void> {
  const count = step.texts?.length;
  const block: Record<string, unknown> = {
    elapsedMs,
    reader: step.reader ?? null,
    statementsRecorded: count ?? null,
    statementIndex: count ? count - 1 : null,
    statement: count ? step.texts![count - 1]!.slice(0, 200) : null,
    pools: [...pools].map((p) => ({
      totalCount: p.totalCount,
      idleCount: p.idleCount,
      waitingCount: p.waitingCount,
    })),
  };
  let written = false;
  const emit = () => {
    if (written) return;
    written = true;
    process.stderr.write(
      `\n=== ${label}: still running after ${afterMs / 1000} s ===\n` +
        JSON.stringify(block, null, 2) +
        "\n=== end ===\n",
    );
  };
  let client: Client | undefined;
  return new Promise<void>((resolve) => {
    let expired = false;
    const deadline = setTimeout(() => {
      expired = true;
      if (!written) {
        block.diagnosticError = "diagnostic deadline exceeded";
        emit();
      }
      client?.connection.stream.destroy();
      resolve();
    }, DIAGNOSTIC_DEADLINE_MS);
    deadline.unref();

    void (async () => {
      try {
        client = new Client({
          connectionString: process.env.DATABASE_URL,
          connectionTimeoutMillis: 3_000,
          statement_timeout: 3_000,
          query_timeout: 4_000,
        });
        // A failed connection emits "error" later; unheard, it would crash the worker.
        client.on("error", () => {});
        await client.connect();
        if (expired) return;
        const activity = await query.call(client, ACTIVITY);
        if (expired) return;
        block.activity = activity.rows;
        const waitingLocks = await query.call(client, WAITING_LOCKS);
        if (expired) return;
        block.waitingLocks = waitingLocks.rows;
      } catch (error) {
        if (expired) return;
        // A server error by its code only: its message can name the user.
        const e = error as { code?: string; message?: string };
        block.diagnosticError = e.code ?? e.message ?? "unknown";
      }
      if (expired) return;
      emit();
      await client?.end().catch(() => {});
      clearTimeout(deadline);
      resolve();
    })();
  });
}
