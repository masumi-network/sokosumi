import type { Client } from "pg";
import {
  digest,
  qualified,
  RehearsalError,
} from "../network-rehearsal/catalog.js";
import {
  inventory,
  lockRelations,
  lockSchemas,
} from "../network-rehearsal/placement.js";
import {
  type boundPlacement,
  requirePlacementSession,
} from "../network-rehearsal/record.js";
import type { DeployArtifact, Role } from "./artifact.js";

type Placement = ReturnType<typeof boundPlacement>["record"];
type History = DeployArtifact["roles"][Role]["migrations"];
interface LedgerRow {
  id: string;
  name: string;
  checksum: string;
  started: string;
  finished: string | null;
  rolledBack: string | null;
  steps: number;
}

export function classifyLedger(
  rows: readonly LedgerRow[],
  migrations: History,
) {
  const checksums = new Map(migrations.map((m) => [m.name, m.checksum]));
  const seen = new Set<string>();
  let applied = 0;
  let rolledBackForeign = 0;
  let corrupt = false;
  const unfinished: { name: string; checksum: string }[] = [];
  let mismatch = false;
  // Finished rows after the complete history, in strictly increasing name order past its
  // last migration: the database ran a newer release (a preview copy of production, say).
  let ahead = 0;
  let last = migrations.at(-1)?.name;
  for (const row of rows) {
    if (
      !row.id ||
      seen.has(row.id) ||
      !row.name ||
      !row.started ||
      !/^[0-9a-f]{64}$/.test(row.checksum) ||
      !Number.isInteger(row.steps) ||
      row.steps < 0 ||
      (row.finished !== null && row.rolledBack !== null)
    )
      corrupt = true;
    seen.add(row.id);
    if (row.rolledBack !== null) {
      if (checksums.get(row.name) !== row.checksum) rolledBackForeign++;
    } else if (row.finished === null) {
      unfinished.push({ name: row.name, checksum: row.checksum });
    } else {
      const expected = migrations[applied++];
      if (!expected && last !== undefined && row.name > last) {
        ahead++;
        last = row.name;
      } else if (
        expected?.name !== row.name ||
        expected.checksum !== row.checksum
      )
        mismatch = true;
    }
  }
  const result = {
    digest: digest(JSON.stringify(rows)),
    rolledBackForeign,
    prefixMatches: !mismatch && !ahead,
    applied,
    unfinished,
  };
  if (corrupt) return { ...result, state: "L-CORRUPT" } as const;
  if (unfinished.length) return { ...result, state: "L-UNFINISHED" } as const;
  if (mismatch) return { ...result, state: "L-MISMATCH" } as const;
  if (ahead) return { ...result, state: "L-AHEAD" } as const;
  if (!applied) return { ...result, state: "L-EMPTY" } as const;
  return {
    ...result,
    state: applied === migrations.length ? "L-CURRENT" : "L-PENDING",
  } as const;
}

const bad = {
  state: "L-BAD",
  digest: null,
  rolledBackForeign: 0,
  prefixMatches: false,
  applied: 0,
  unfinished: [],
} as const;

// A refusal rolls back to its own savepoint and leaves the caller's transaction usable. Only a bound, readable ledger has a digest.
export async function inspectLedger(
  db: Client,
  record: Placement,
  role: Role,
  migrations: History,
  options: { allowUnbound?: true } = {},
) {
  try {
    await db.query("SAVEPOINT ledger_read");
    let observation;
    try {
      await requirePlacementSession(db);
      if (
        !record.bindings.namespaces?.[role] ||
        (!record.splitLedgerOids?.[role] && !options.allowUnbound)
      )
        throw new RehearsalError("A bound ledger is required.");
      await lockSchemas(db, record.bindings.namespaces, [role]);
      const name = "_prisma_migrations";
      if (!record.splitLedgerOids?.[role] && options.allowUnbound) {
        const {
          rows: [found],
        } = await db.query(
          `SELECT pg_catalog.current_setting('client_encoding') AS encoding,
            EXISTS(SELECT FROM pg_catalog.pg_class WHERE relnamespace OPERATOR(pg_catalog.=) $1::pg_catalog.oid
              AND relname OPERATOR(pg_catalog.=) '_prisma_migrations') AS present`,
          [record.bindings.namespaces[role]],
        );
        if (found.encoding !== "UTF8")
          throw new RehearsalError("UTF8 is required.");
        if (!found.present) {
          await db.query("RELEASE SAVEPOINT ledger_read");
          return {
            ...classifyLedger([], migrations),
            state: "L-ABSENT",
          } as const;
        }
        if (record.checkpoint?.role !== role)
          throw new RehearsalError("An open role checkpoint is required.");
      }
      const relations = await inventory(db, [{ schema: role, name }]);
      const [locked] = await lockRelations(db, relations, "ACCESS SHARE");
      if (
        record.splitLedgerOids?.[role] &&
        locked.oid !== record.splitLedgerOids[role]
      )
        throw new RehearsalError("The recorded ledger is required.");
      const columns = await db.query(
        `SELECT FROM pg_catalog.pg_attribute
         WHERE attrelid OPERATOR(pg_catalog.=) $1::pg_catalog.oid AND NOT attisdropped
           AND pg_catalog.current_setting('client_encoding') OPERATOR(pg_catalog.=) 'UTF8'
           AND attgenerated OPERATOR(pg_catalog.=) ''
           AND ((attname OPERATOR(pg_catalog.=) ANY('{id,migration_name,checksum}'::pg_catalog.name[])
                AND atttypid OPERATOR(pg_catalog.=) 'pg_catalog.varchar'::pg_catalog.regtype
                AND attcollation OPERATOR(pg_catalog.=) 'pg_catalog."default"'::pg_catalog.regcollation)
             OR (attname OPERATOR(pg_catalog.=) ANY('{started_at,finished_at,rolled_back_at}'::pg_catalog.name[])
                AND atttypid OPERATOR(pg_catalog.=) 'pg_catalog.timestamptz'::pg_catalog.regtype
                AND attcollation OPERATOR(pg_catalog.=) 0::pg_catalog.oid)
             OR (attname OPERATOR(pg_catalog.=) 'applied_steps_count'
                AND atttypid OPERATOR(pg_catalog.=) 'pg_catalog.int4'::pg_catalog.regtype
                AND attcollation OPERATOR(pg_catalog.=) 0::pg_catalog.oid))`,
        [locked.oid],
      );
      if (columns.rowCount !== 7)
        throw new RehearsalError("Readable ledger columns are required.");
      // The binary timestamps preserve PostgreSQL microseconds across session time zones.
      const { rows } = await db.query<LedgerRow>(
        `SELECT id, migration_name AS name, checksum,
           pg_catalog.encode(pg_catalog.timestamptz_send(started_at),'hex') AS started,
           pg_catalog.encode(pg_catalog.timestamptz_send(finished_at),'hex') AS finished,
           pg_catalog.encode(pg_catalog.timestamptz_send(rolled_back_at),'hex') AS "rolledBack",
           applied_steps_count AS steps FROM ONLY ${qualified(role, name)}
         ORDER BY started_at USING OPERATOR(pg_catalog.<), id COLLATE pg_catalog."C" USING OPERATOR(pg_catalog.<)`,
      );
      observation = classifyLedger(rows, migrations);
    } catch (error) {
      await db.query(
        "ROLLBACK TO SAVEPOINT ledger_read; RELEASE SAVEPOINT ledger_read",
      );
      if (
        error instanceof RehearsalError ||
        (error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "42501")
      )
        return bad;
      throw error;
    }
    await db.query("RELEASE SAVEPOINT ledger_read");
    return observation;
  } catch {
    throw new Error("Migration ledger inspection failed.");
  }
}
