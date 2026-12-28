import type { Client } from "pg";
import { RehearsalError } from "./catalog.js";
import {
  type LockedRelation,
  MEMBERS,
  MINE,
  type Namespaces,
  placementSchemas,
  settled,
} from "./placement.js";

export interface WipeBaseline {
  transaction: string;
  targets: readonly string[];
  relations: Readonly<Record<string, string>>;
}

const path = "pg_catalog.current_setting('search_path')";
// A virtualxid lock has no database OID. Its owner also holds our database locks.
const transaction = `(SELECT x.virtualxid FROM pg_catalog.pg_locks x
  WHERE x.locktype OPERATOR(pg_catalog.=) 'virtualxid' AND x.granted
    AND x.virtualxid OPERATOR(pg_catalog.=) x.virtualtransaction
    AND EXISTS (SELECT FROM pg_catalog.pg_locks l WHERE ${MINE}
      AND l.pid OPERATOR(pg_catalog.=) x.pid))`;
const relations = `(SELECT pg_catalog.jsonb_object_agg(c.oid, pg_catalog.jsonb_build_array(
    c.relnamespace, pg_catalog.format('%I.%I', n.nspname, c.relname), c.relkind, c.relfilenode)::pg_catalog.text)
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
  WHERE c.relkind OPERATOR(pg_catalog.=) ANY('{r,p,m,S}'::pg_catalog."char"[])
    AND c.relpersistence OPERATOR(pg_catalog.<>) 't'
    AND n.nspname OPERATOR(pg_catalog.<>) ALL('{pg_catalog,information_schema}'::pg_catalog.name[]))`;

function refuse(message: string): never {
  throw new RehearsalError(message);
}

function checkPath(value: string) {
  if (value !== "pg_catalog") refuse("The wipe requires the catalog path.");
}

async function requireCatalogNames(db: Client) {
  const { rowCount } =
    await db.query(`SELECT WHERE ${path} OPERATOR(pg_catalog.=) 'pg_catalog'
    AND 'text'::pg_catalog.regtype OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype`);
  if (!rowCount) refuse("The wipe requires the built-in catalog names.");
}

function safeError(error: unknown, check: string) {
  return error instanceof RehearsalError ? error : new RehearsalError(check);
}

/** After binding the four schemas, locking targets and cleanup tables, and checking outside keys. */
export async function heapFilenodes(
  db: Client,
  input: {
    namespaces: Namespaces;
    members: Namespaces;
    ledger: string;
    targets: LockedRelation[];
  },
): Promise<WipeBaseline> {
  const targets = input.targets.map(({ oid }) => oid);
  try {
    await settled(db);
    await requireCatalogNames(db);
    // Accept the shared placement expressions only with the catalog path.
    const {
      rows: [row],
    } = await db.query<{
      path: string;
      transaction: string | null;
      members: Record<string, string>;
      invalid: string | null;
      preprod: string[];
      relations: WipeBaseline["relations"];
    }>(
      `SELECT ${path} AS path, ${relations} AS relations, ${transaction} AS transaction,
      (SELECT pg_catalog.jsonb_object_agg(ns, coalesce(${MEMBERS("ns")}, ''))
       FROM pg_catalog.unnest($1::pg_catalog.oid[]) ns) AS members,
      (SELECT t::pg_catalog.text FROM pg_catalog.unnest($2::pg_catalog.oid[]) t
       LEFT JOIN pg_catalog.pg_class c ON c.oid OPERATOR(pg_catalog.=) t
       WHERE c.oid IS NULL OR c.relkind OPERATOR(pg_catalog.<>) 'r'
         OR c.relnamespace OPERATOR(pg_catalog.<>) $3::pg_catalog.oid
         OR NOT EXISTS (SELECT FROM pg_catalog.pg_locks l WHERE ${MINE} AND l.granted
           AND l.relation OPERATOR(pg_catalog.=) t AND l.locktype OPERATOR(pg_catalog.=) 'relation'
           AND l.mode OPERATOR(pg_catalog.=) 'AccessExclusiveLock') LIMIT 1) AS invalid,
      ARRAY(SELECT c.oid::pg_catalog.text FROM pg_catalog.pg_class c
        WHERE c.relnamespace OPERATOR(pg_catalog.=) $3::pg_catalog.oid
          AND c.relkind OPERATOR(pg_catalog.=) ANY('{r,p}'::pg_catalog."char"[])) AS preprod`,
      [Object.values(input.namespaces), targets, input.namespaces.preprod],
    );
    checkPath(row.path);
    if (!row.transaction) refuse("Missing wipe baseline transaction.");
    for (const schema of placementSchemas)
      if (row.members[input.namespaces[schema]] !== input.members[schema])
        refuse(`Recorded membership differs for ${schema}.`);
    if (row.invalid) {
      const target = input.targets.find(({ oid }) => oid === row.invalid)!;
      refuse(
        `${target.schema}.${target.name} is not a locked ordinary Preprod target.`,
      );
    }
    const expected = new Set([...targets, input.ledger]);
    if (
      expected.size !== targets.length + 1 ||
      row.preprod.length !== expected.size ||
      row.preprod.some((oid) => !expected.has(oid))
    )
      refuse(
        "The wipe targets and recorded ledger must cover Preprod exactly.",
      );
    return { targets, relations: row.relations, transaction: row.transaction };
  } catch (error) {
    throw safeError(error, "Could not read the wipe baseline.");
  }
}

/**
 * Flush deferred writes, verify the final snapshot and end the writer's transaction.
 * Every write, including the record step on a table in written, precedes the witness.
 * Must be called at top level; a caller's savepoint is refused.
 * The final snapshot verifies the identity and heap of each kept relation. It also
 * refuses holdable cursors and deferrable triggers on write-locked relations.
 * After the final statement the sealed transaction cannot write permanent rows or sequences
 * or create or drop objects. A storage rewrite that preserves rows is outside that guarantee.
 * A server error at COMMIT rolls back the wipe. Only a lost reply leaves the outcome unknown.
 */
export async function wipeWitness(
  db: Client,
  baseline: WipeBaseline,
  written: LockedRelation[],
): Promise<void> {
  let committing = false;
  let verifying = false;
  try {
    await settled(db);
    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    await requireCatalogNames(db);
    await db.query("SET LOCAL transaction_read_only = on");
    verifying = true;
    const {
      rows: [row],
    } = await db.query<{
      path: string;
      transaction: string | null;
      sealed: boolean;
      holdable: boolean;
      deferrable: boolean;
      relations: WipeBaseline["relations"] | null;
      locks: { oid: string; name: string | null; mode: string }[] | null;
    }>(`WITH write_locks AS (SELECT l.relation, l.mode FROM pg_catalog.pg_locks l
        WHERE ${MINE} AND l.granted AND l.locktype OPERATOR(pg_catalog.=) 'relation'
          AND l.mode OPERATOR(pg_catalog.<>) ALL('{AccessShareLock,RowShareLock}'::pg_catalog.text[]))
      SELECT ${path} AS path, ${relations} AS relations, ${transaction} AS transaction,
      pg_catalog.pg_export_snapshot() IS NOT NULL
        AND pg_catalog.current_setting('transaction_read_only') OPERATOR(pg_catalog.=) 'on' AS sealed,
      EXISTS (SELECT FROM pg_catalog.pg_cursors cur WHERE cur.is_holdable) AS holdable,
      EXISTS (SELECT FROM write_locks l JOIN pg_catalog.pg_trigger t
        ON t.tgrelid OPERATOR(pg_catalog.=) l.relation WHERE t.tgdeferrable) AS deferrable,
      (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('oid', l.relation::pg_catalog.text,
        'name', CASE WHEN c.oid IS NOT NULL THEN pg_catalog.format('%I.%I', n.nspname, c.relname) END,
        'mode', l.mode)) FROM write_locks l
       LEFT JOIN pg_catalog.pg_class c ON c.oid OPERATOR(pg_catalog.=) l.relation
       LEFT JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
       WHERE c.oid IS NULL OR (n.nspname OPERATOR(pg_catalog.<>) 'pg_catalog' AND
           c.relkind OPERATOR(pg_catalog.=) ANY('{r,p,v,m,f}'::pg_catalog."char"[]))) AS locks`);
    verifying = false;
    checkPath(row.path);
    if (row.transaction !== baseline.transaction)
      refuse("The wipe requires the baseline transaction.");
    if (!row.sealed) refuse("The wipe requires a read-only transaction.");
    if (row.holdable) refuse("The wipe requires all holdable cursors closed.");
    if (row.deferrable)
      refuse("Deferrable trigger on a write-locked wipe relation.");
    const targets = new Set(baseline.targets);
    const cleanup = new Set(written.map(({ oid }) => oid));
    for (const { oid, name, mode } of row.locks ?? []) {
      if (!name) {
        const previous = baseline.relations[oid];
        const label = previous ? (JSON.parse(previous) as string[])[1] : oid;
        refuse(`Lock on a missing wipe relation: ${label}.`);
      }
      if (
        !targets.has(oid) &&
        !(cleanup.has(oid) && mode === "RowExclusiveLock")
      )
        refuse(`Unexpected wipe lock on ${name}.`);
    }
    const live = row.relations ?? {};
    for (const oid of new Set([
      ...Object.keys(baseline.relations),
      ...Object.keys(live),
    ])) {
      const before = baseline.relations[oid];
      const after = live[oid];
      if (before === after && !targets.has(oid)) continue;
      const [ns, name, kind, node] = JSON.parse(before ?? after) as string[];
      if (!before || !after || !targets.has(oid))
        refuse(`Wipe relation changed: ${name}.`);
      const [nowNs, nowName, nowKind, nowNode] = JSON.parse(after) as string[];
      if (
        ns !== nowNs ||
        name !== nowName ||
        kind !== nowKind ||
        node === nowNode
      )
        refuse(`Wipe target did not receive only a new heap: ${name}.`);
    }
    committing = true;
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    if (
      verifying &&
      error instanceof Error &&
      "code" in error &&
      error.code === "25001"
    )
      refuse("The wipe requires a top-level transaction.");
    if (!committing) throw safeError(error, "Could not verify the wipe.");
    if (
      error instanceof Error &&
      "severity" in error &&
      error.severity === "ERROR"
    )
      refuse("Wipe commit failed. The wipe was rolled back.");
    refuse("Wipe commit outcome is unknown.");
  }
}
