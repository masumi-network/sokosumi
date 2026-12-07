import type { Client } from "pg";
import { RehearsalError, sqlState } from "./catalog.js";
import type { Destination } from "./destination.js";
import {
  boundCounts,
  inventory,
  lockRelations,
  lockSchemas,
} from "./placement.js";
import {
  type Bindings,
  boundPlacement,
  openStep,
  placementLockWitness,
  type RecordState,
  readPlacement,
  requirePlacementSession,
  type Step,
} from "./record.js";
import { connection, disconnect } from "./runner.js";

export interface Quiescence {
  placementLocks: number;
  prismaLocks: number;
  sokosumiBackends: number;
}

export type Placement<T> =
  | { outcome: "busy" }
  | { outcome: "refused"; reason: string }
  | { outcome: "done"; value: T };

const databaseOid =
  "(SELECT oid FROM pg_catalog.pg_database WHERE datname OPERATOR(pg_catalog.=) pg_catalog.current_database())";
const placementKey =
  "(classid, objid, objsubid) OPERATOR(pg_catalog.=) (40, 45, 2)";

async function quiescence(db: Client) {
  const { rows } = await db.query<Quiescence>(`
    SELECT (pg_catalog.count(*) FILTER (WHERE ${placementKey}
              AND (pid IS NULL OR pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid())))::pg_catalog.int4 AS "placementLocks",
           (pg_catalog.count(*) FILTER (WHERE (classid, objid, objsubid) OPERATOR(pg_catalog.=) (0, 72707369, 1)))::pg_catalog.int4 AS "prismaLocks",
           (SELECT pg_catalog.count(*)::pg_catalog.int4 FROM pg_catalog.pg_stat_activity
            WHERE datid OPERATOR(pg_catalog.=) ${databaseOid} AND pid OPERATOR(pg_catalog.<>) pg_catalog.pg_backend_pid()
              AND pg_catalog.starts_with(application_name, 'sokosumi-')) AS "sokosumiBackends"
    FROM pg_catalog.pg_locks WHERE locktype OPERATOR(pg_catalog.=) 'advisory' AND database OPERATOR(pg_catalog.=) ${databaseOid}`);
  return rows[0];
}

export async function withPlacement<T>(
  destination: Pick<Destination, "pgConfig" | "endpointDigest">,
  use: (placement: {
    db: Client;
    state: RecordState;
    quiescence: Quiescence;
  }) => Promise<T>,
): Promise<Placement<T>> {
  const db = connection(destination.pgConfig);
  try {
    let state: RecordState;
    let counts: Quiescence;
    try {
      await db.connect();
      await db.query("SET search_path = pg_catalog");
      const { rows } = await db.query<{ acquired: boolean }>(
        "SELECT pg_catalog.pg_try_advisory_lock(40, 45) AS acquired",
      );
      if (!rows[0].acquired) return { outcome: "busy" };

      try {
        await db.query("BEGIN");
        await db.query("SET LOCAL row_security = off");
        await lockSchemas(db, undefined, ["public"]);
        state = await readPlacement(db, destination);
      } catch (error) {
        await db.query("ROLLBACK").catch(() => {});
        throw error;
      }
      await db.query("ROLLBACK");
      counts = await quiescence(db);
    } catch (error) {
      return {
        outcome: "refused",
        reason:
          error instanceof RehearsalError ? error.message : sqlState(error),
      };
    }

    const value = await use({ db, state, quiescence: counts });
    const missingLock = "Placement lock was not held through the callback.";
    const openTransaction = "Placement callback left a transaction open.";
    const witness = await db
      .query(placementLockWitness)
      .catch((error: unknown) => {
        // ReadyForQuery can outlive its backend. An aborted transaction still answers.
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "25P02"
        )
          throw new RehearsalError(openTransaction);
        throw new RehearsalError(missingLock);
      });
    // A throw leaves the outcome of the callback's statements unknown. The caller reads placement state again.
    if (db.getTransactionStatus() !== "I")
      throw new RehearsalError(openTransaction);
    if (!witness.rowCount) throw new RehearsalError(missingLock);
    return { outcome: "done", value };
  } finally {
    await disconnect(db);
  }
}

export async function holdSchemas<T>(
  db: Client,
  step: Step,
  run: () => Promise<T>,
): Promise<T> {
  await requirePlacementSession(db);
  if (db.getTransactionStatus() !== "I")
    throw new RehearsalError("Schema holder requires an idle session.");
  await db.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
  try {
    await db.query(
      "SET LOCAL row_security = off; SET LOCAL idle_in_transaction_session_timeout = 0; SET LOCAL transaction_timeout = 0",
    );
    await lockSchemas(db);
    const state = boundPlacement(await readPlacement(db, step.destination));
    openStep(state.record, step);
    // The virtual transaction identifies the holder even when the child ends it and opens another.
    const xid = `SELECT virtualtransaction FROM pg_catalog.pg_locks WHERE locktype OPERATOR(pg_catalog.=) 'virtualxid'
        AND pid OPERATOR(pg_catalog.=) pg_catalog.pg_backend_pid() AND mode OPERATOR(pg_catalog.=) 'ExclusiveLock' AND granted`;
    const before = (await db.query(xid)).rows[0].virtualtransaction;
    const value = await run();
    if (
      (await db.query(xid)).rows[0]?.virtualtransaction !== before ||
      db.getTransactionStatus() !== "T"
    )
      throw new RehearsalError("Schema holder ended before the child.");
    await lockSchemas(db, state.record.bindings.namespaces);
    return value;
  } finally {
    await db.query("ROLLBACK");
  }
}

export async function preprodPaused(
  db: Client,
  bindings: Pick<Bindings, "namespaces" | "membership">,
) {
  await requirePlacementSession(db);
  if (db.getTransactionStatus() !== "T")
    throw new RehearsalError("Pause check requires a transaction.");
  if (!bindings?.namespaces?.shared || !bindings.membership?.shared)
    throw new RehearsalError("Recorded shared bindings required.");
  await lockSchemas(db, bindings.namespaces, ["shared"]);
  const relations = await inventory(db, [
    { schema: "shared", name: "sync_metadata" },
  ]);
  const [locked] = await lockRelations(db, relations, "ACCESS SHARE");
  if (locked.members !== bindings.membership.shared)
    throw new RehearsalError("Pause table membership differs.");
  const columns = await db.query(
    `SELECT FROM pg_catalog.pg_attribute
    WHERE attrelid OPERATOR(pg_catalog.=) $1::pg_catalog.oid AND NOT attisdropped
      AND attname OPERATOR(pg_catalog.=) ANY(ARRAY['key','cursorId']::pg_catalog.name[])
      AND atttypid OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype AND attcollation OPERATOR(pg_catalog.=) 'pg_catalog."default"'::pg_catalog.regcollation`,
    [locked.oid],
  );
  if (columns.rowCount !== 2)
    throw new RehearsalError(
      "Pause columns must be text with default collation.",
    );
  const counts = await boundCounts(db, locked, {
    where: { key: "network-pause:preprod", cursorId: "paused" },
  });
  return counts.length === 1 && counts[0].count === 1;
}
