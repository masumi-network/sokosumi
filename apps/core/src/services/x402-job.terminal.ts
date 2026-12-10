import * as Sentry from "@sentry/node";
import { AgentJobStatus } from "@sokosumi/database";
import { X402_JOB_STALE_MS } from "@sokosumi/database/helpers";
import { netType } from "@sokosumi/database/sql-tables";
import { v7 as uuidv7 } from "uuid";

import type { NetworkDb, NetworkScope } from "@/lib/db/network-scope";
import { getDriverSqlState } from "@/lib/external-service-errors";
import type { X402ReplayResult } from "@/services/x402-job.resource";

/**
 * A result recorded this close to the 5-minute deadline, or later, is FAILED
 * `timeout`: a reader may already show the Job as FAILED, and a status never
 * moves back. Covers clock skew between Core and PostgreSQL.
 */
const X402_JOB_RESULT_MARGIN_MS = 30_000;
/** The deadline after the Job's creation, as a PostgreSQL interval. */
const X402_JOB_RESULT_DEADLINE = `${X402_JOB_STALE_MS - X402_JOB_RESULT_MARGIN_MS} milliseconds`;
/**
 * The longest one statement of a terminal write may run, lock waits
 * included. A COMPLETED write reads the clock before the deadline, so it
 * commits within this bound of the deadline: still before the stale time
 * that readers show as FAILED. The FAILED fallback has the same bound, so a
 * blocked row never holds the request and its connection.
 */
const X402_JOB_TERMINAL_WRITE_BOUND_MS = 10_000;
if (X402_JOB_TERMINAL_WRITE_BOUND_MS >= X402_JOB_RESULT_MARGIN_MS) {
  throw new Error("The terminal write bound must be less than the margin");
}
/**
 * How long after the hire starts the paid call may run, retry included: a
 * result that lands later than this cannot be written before the deadline.
 */
export const X402_JOB_REPLAY_BUDGET_MS =
  X402_JOB_STALE_MS -
  X402_JOB_RESULT_MARGIN_MS -
  X402_JOB_TERMINAL_WRITE_BOUND_MS;
/** SQLSTATEs of a statement or lock wait that ran past the bound. */
const BOUND_SQL_STATES = new Set(["57014", "55P03"]);

export interface Terminal {
  status: AgentJobStatus;
  result: string | null;
}

/**
 * Writes `wanted` as the Job's terminal event, inside the caller's
 * transaction `tx`. Three statements, so each later one has a fresh snapshot
 * under Read Committed and sees a writer that committed while this one
 * waited: it locks the Job row; returns the terminal event the Job already
 * holds, if any, and writes nothing; else reads the database clock and
 * writes FAILED `timeout` instead when the deadline has passed. Returns the
 * terminal event the Job holds afterwards, or null when the Job is gone.
 */
async function writeTerminal(
  scope: NetworkScope,
  tx: NetworkDb,
  jobId: string,
  wanted: Terminal,
  timeout: string,
): Promise<Terminal | null> {
  const { networkTable, network } = scope;
  const jobs = networkTable("Job");
  const events = networkTable("jobEvent");
  const statusType = netType(network, "AgentJobStatus");
  const [job] = await tx.$queryRaw<{ id: string }[]>`
    SELECT j."id" FROM ${jobs} j WHERE j."id" = ${jobId} FOR UPDATE
  `;
  if (!job) return null;
  const [held] = await tx.$queryRaw<Terminal[]>`
    SELECT e."status"::text AS "status", e."result" FROM ${events} e
    WHERE e."jobId" = ${jobId} AND e.status::text <> ${AgentJobStatus.INITIATED}
    ORDER BY e."createdAt" DESC LIMIT 1
  `;
  if (held) return held;
  const [written] = await tx.$queryRaw<Terminal[]>`
    WITH decided AS (
      SELECT j."id", j."createdAt",
        clock_timestamp() AT TIME ZONE 'UTC' AS "at"
      FROM ${jobs} j WHERE j."id" = ${jobId}
    )
    INSERT INTO ${events} ("id", "createdAt", "updatedAt", "jobId", "status", "result")
    SELECT ${uuidv7()},
      GREATEST(d."at", d."createdAt" + INTERVAL '1 millisecond'),
      GREATEST(d."at", d."createdAt" + INTERVAL '1 millisecond'),
      d."id",
      (CASE WHEN d."at" >= d."createdAt" + ${X402_JOB_RESULT_DEADLINE}::interval
        THEN ${AgentJobStatus.FAILED} ELSE ${wanted.status} END)::text::${statusType},
      CASE WHEN d."at" >= d."createdAt" + ${X402_JOB_RESULT_DEADLINE}::interval
        THEN ${timeout} ELSE ${wanted.result} END
    FROM decided d
    RETURNING "status"::text AS "status", "result"
  `;
  return written ?? null;
}

/**
 * Writes `wanted` in its own transaction, each statement bounded by
 * `X402_JOB_TERMINAL_WRITE_BOUND_MS`. Any wait, such as the Job lock or a
 * lock in a trigger after the clock read, stays inside the bound.
 */
function writeBounded(
  scope: NetworkScope,
  jobId: string,
  wanted: Terminal,
  timeout: string,
): Promise<Terminal | null> {
  const bound = String(X402_JOB_TERMINAL_WRITE_BOUND_MS);
  return scope.netTransactionOnce(
    async (tx) => {
      await tx.$queryRaw`
        SELECT set_config('statement_timeout', ${bound}, true),
          set_config('lock_timeout', ${bound}, true)
      `;
      return writeTerminal(scope, tx, jobId, wanted, timeout);
    },
    // Prisma rolls back a transaction older than the margin, so even the
    // commit lands before the stale time.
    { timeout: X402_JOB_RESULT_MARGIN_MS },
  );
}

/**
 * Whether the COMPLETED write ran past its bound or its transaction expired.
 * Every Prisma P2028 counts as a timeout, whatever expired the transaction:
 * that fails closed to FAILED, and Sentry gets the original error.
 */
function isBoundExceeded(error: unknown): boolean {
  const sqlState = getDriverSqlState(error);
  if (sqlState !== null && BOUND_SQL_STATES.has(sqlState)) return true;
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2028"
  );
}

/**
 * Records the paid call's outcome as the Job's terminal event. A COMPLETED
 * write that runs past its bound becomes FAILED `timeout`; one that fails
 * otherwise becomes FAILED `unsupported_result`. So a Job never turns
 * COMPLETED after readers show it FAILED. If the FAILED write fails too, it
 * is not retried: the Job stays INITIATED, reads FAILED once stale, and this
 * returns FAILED `timeout`, the status readers will see. The debit stands
 * either way. Returns the terminal event, or null when the Job is gone.
 */
export async function recordReplay(
  scope: NetworkScope,
  jobId: string,
  agentId: string,
  replay: X402ReplayResult,
): Promise<Terminal | null> {
  const failure = (kind: string) =>
    JSON.stringify({ kind, httpStatus: replay.httpStatus });
  const timeout = failure("timeout");
  const report = (error: unknown, status: AgentJobStatus) =>
    Sentry.captureException(error, {
      tags: { error_type: "x402_job_result_write_failed" },
      extra: { agentId, jobId, status },
    });
  let failed: Terminal = {
    status: AgentJobStatus.FAILED,
    result: failure(replay.ok ? "unsupported_result" : replay.kind),
  };
  if (replay.ok) {
    try {
      return await writeBounded(
        scope,
        jobId,
        { status: AgentJobStatus.COMPLETED, result: replay.body },
        timeout,
      );
    } catch (error) {
      report(error, AgentJobStatus.COMPLETED);
      if (isBoundExceeded(error))
        failed = { status: AgentJobStatus.FAILED, result: timeout };
    }
  }
  try {
    return await writeBounded(scope, jobId, failed, timeout);
  } catch {
    // Fixed text only: the error may quote row values.
    Sentry.captureMessage("x402 Job FAILED write did not complete", {
      level: "error",
      tags: { error_type: "x402_job_result_write_failed" },
      extra: { agentId, jobId, status: AgentJobStatus.FAILED },
    });
    return { status: AgentJobStatus.FAILED, result: timeout };
  }
}
