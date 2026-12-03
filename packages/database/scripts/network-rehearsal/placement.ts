import type { Client } from "pg";
import { qualified, RehearsalError, sqlState } from "./catalog.js";

// Bound checks for the placement record's consumers: every fact is read from
// PostgreSQL on the caller's one backend, inside the caller's transaction, and
// stays true until that transaction ends. Nothing here opens or ends one.
export const placementSchemas = [
  "public",
  "shared",
  "mainnet",
  "preprod",
] as const;
export type PlacementSchema = (typeof placementSchemas)[number];
export type Namespaces = Record<PlacementSchema, string>;

export interface BoundRelation {
  schema: PlacementSchema;
  name: string;
  oid: string;
  rowType: string;
  namespace: string;
  columns: string;
}

const lockModes = {
  "ACCESS SHARE": "AccessShareLock",
  "ROW EXCLUSIVE": "RowExclusiveLock",
  "ACCESS EXCLUSIVE": "AccessExclusiveLock",
} as const;

function refuse(reason: string): never {
  throw new RehearsalError(reason);
}

const label = ({ schema, name }: Pick<BoundRelation, "schema" | "name">) =>
  `${schema}.${name}`;

// pg_locks is not a snapshot: it shows what this backend holds now.
const HELD = `FROM pg_catalog.pg_locks l
  WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
    AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d
      WHERE d.datname = pg_catalog.current_database())`;

/**
 * Takes the four schema-object locks, in order, and proves them. A table lock
 * alone lets `ALTER SCHEMA … RENAME` commit; these make it wait for the
 * transaction. `recorded` are the namespace OIDs the caller trusts.
 */
export async function lockSchemas(db: Client, recorded?: Namespaces) {
  const locked = {} as Namespaces;
  for (const schema of placementSchemas) {
    try {
      // Resolving the address is what takes the AccessShareLock.
      const { rows } = await db.query<{ oid: string }>(
        `SELECT objid::text AS oid FROM pg_catalog.pg_get_object_address(
           'schema', ARRAY[$1::text], ARRAY[]::text[])`,
        [schema],
      );
      locked[schema] = rows[0].oid;
    } catch (error) {
      refuse(`Schema ${schema} cannot be bound: ${sqlState(error)}.`);
    }
  }
  const { rows } = await db.query<{ oid: string }>(
    `SELECT l.objid::text AS oid ${HELD} AND l.locktype = 'object'
       AND l.mode = 'AccessShareLock' AND l.objsubid = 0
       AND l.classid = 'pg_catalog.pg_namespace'::pg_catalog.regclass`,
  );
  const held = new Set(rows.map(({ oid }) => oid));
  for (const schema of placementSchemas) {
    if (!held.has(locked[schema]))
      refuse(`Schema ${schema} has no granted lock witness.`);
    if (recorded && recorded[schema] !== locked[schema])
      refuse(`Schema ${schema} is not the recorded namespace.`);
  }
  return locked;
}

/**
 * Reads what each named table is and refuses any shape whose `ONLY` read or
 * wipe would miss or hide rows: anything but a permanent ordinary table, row
 * security, a rule, and an inheritance or partition edge in either direction.
 */
export async function inventory(
  db: Client,
  tables: Pick<BoundRelation, "schema" | "name">[],
) {
  const { rows } = await db.query<BoundRelation & { refusal: string | null }>(
    `SELECT w.schema, w.name, c.oid::text AS oid, c.reltype::text AS "rowType",
       n.oid::text AS namespace,
       (SELECT md5(pg_catalog.string_agg(pg_catalog.concat_ws(' ', a.attnum, a.attname,
           a.atttypid, a.atttypmod, a.attcollation, a.attnotnull), ',' ORDER BY a.attnum))
         FROM pg_catalog.pg_attribute a
         WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
       CASE WHEN c.oid IS NULL THEN 'is missing'
         WHEN c.relkind <> 'r' THEN 'is not an ordinary table'
         WHEN c.relpersistence <> 'p' THEN 'is not permanent'
         WHEN c.relrowsecurity OR c.relforcerowsecurity THEN 'has row security'
         WHEN EXISTS (SELECT FROM pg_catalog.pg_rewrite r WHERE r.ev_class = c.oid)
           THEN 'has a rule'
         WHEN c.relispartition OR EXISTS (SELECT FROM pg_catalog.pg_inherits i
           WHERE c.oid IN (i.inhrelid, i.inhparent)) THEN 'has an inheritance or partition edge'
       END AS refusal
     FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS w(schema, name, position)
     LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = w.schema
     LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = w.name
     ORDER BY w.position`,
    [tables.map(({ schema }) => schema), tables.map(({ name }) => name)],
  );
  return rows.map(({ refusal, ...relation }) =>
    refusal ? refuse(`${label(relation)} ${refusal}.`) : relation,
  );
}

/**
 * Locks an inventory in a fixed order and proves that each name is, live, the
 * relation that was inventoried. The inventory may be this transaction's
 * snapshot or one recorded earlier: a table replaced or exchanged in between
 * takes the lock under the old name and is refused here.
 */
export async function lockRelations(
  db: Client,
  relations: BoundRelation[],
  mode: keyof typeof lockModes,
) {
  const name = (relation: BoundRelation) =>
    qualified(relation.schema, relation.name);
  const ordered = relations.toSorted((a, b) =>
    name(a) < name(b) ? -1 : Number(name(a) !== name(b)),
  );
  for (const relation of ordered) {
    try {
      await db.query(`LOCK TABLE ONLY ${name(relation)} IN ${mode} MODE`);
    } catch (error) {
      refuse(`${label(relation)} cannot be locked: ${sqlState(error)}.`);
    }
  }
  // to_regclass reads the live catalog, also under a repeatable-read snapshot.
  const { rows } = await db.query<{ oid: string | null; held: boolean }>(
    `SELECT pg_catalog.to_regclass(w.name)::oid::text AS oid,
       EXISTS (SELECT ${HELD} AND l.locktype = 'relation' AND l.mode = $2
         AND l.relation = pg_catalog.to_regclass(w.name)) AS held
     FROM unnest($1::text[]) WITH ORDINALITY AS w(name, position) ORDER BY w.position`,
    [ordered.map(name), lockModes[mode]],
  );
  // Read committed sees a drift of shape or columns since the inventory here.
  const live = await inventory(db, ordered);
  for (const [index, relation] of ordered.entries()) {
    if (
      rows[index].oid !== relation.oid ||
      !rows[index].held ||
      (["oid", "rowType", "namespace", "columns"] as const).some(
        (field) => live[index][field] !== relation[field],
      )
    )
      refuse(`${label(relation)} is not the relation that was inventoried.`);
  }
}

/** Per schema, a hash of its tables' names and OIDs: it survives a rewrite and
 * changes when a table enters, leaves or is exchanged. */
export async function membership(db: Client, namespaces: Namespaces) {
  const { rows } = await db.query<{ namespace: string; hash: string }>(
    `SELECT c.relnamespace::text AS namespace,
       pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.string_agg(
         c.relname || '/' || c.oid, ',' ORDER BY c.relname COLLATE "C"), 'UTF8')), 'hex') AS hash
     FROM pg_catalog.pg_class c
     WHERE c.relkind IN ('r', 'p') AND c.relnamespace::text = ANY($1)
     GROUP BY c.relnamespace`,
    [Object.values(namespaces)],
  );
  const hashes = new Map(rows.map(({ namespace, hash }) => [namespace, hash]));
  return Object.fromEntries(
    placementSchemas.map((schema) => [
      schema,
      hashes.get(namespaces[schema]) ?? "",
    ]),
  ) as Namespaces;
}

/**
 * Counts rows of a bound relation, per `key` when one is given. The one-row
 * left join returns the relation's row type even when nothing matches, so a
 * zero is a read of the inventoried heap and never a view or another table
 * under its name. `predicate` and `key` are SQL over the alias `r`.
 */
export async function boundCounts(
  db: Client,
  relation: BoundRelation,
  predicate = "true",
  values: unknown[] = [],
  key = "NULL",
) {
  const { rows } = await db.query<{
    type: string;
    key: string | null;
    count: string;
  }>(
    `SELECT pg_catalog.pg_typeof(r)::oid::text AS type, (${key})::text AS key,
       count(r.tableoid)::text AS count
     FROM (SELECT 1) one
     LEFT JOIN ONLY ${qualified(relation.schema, relation.name)} r ON ${predicate}
     GROUP BY 1, 2 ORDER BY 2`,
    values,
  );
  if (!rows.length || rows.some(({ type }) => type !== relation.rowType))
    refuse(`${label(relation)} did not return its own row type.`);
  return rows
    .filter(({ count }) => count !== "0")
    .map(({ key, count }) => ({ key, count: Number(count) }));
}

export async function heapFilenodes(
  db: Client,
  relations: Pick<BoundRelation, "oid">[],
) {
  const { rows } = await db.query<{ oid: string; filenode: string | null }>(
    `SELECT oid::text AS oid, pg_catalog.pg_relation_filenode(oid)::text AS filenode
     FROM unnest($1::oid[]) AS oid`,
    [relations.map(({ oid }) => oid)],
  );
  return new Map(rows.map(({ oid, filenode }) => [oid, filenode]));
}

/**
 * The wipe contract, checked after the writes and before COMMIT: exactly the
 * `wiped` tables hold ACCESS EXCLUSIVE and have a new heap, exactly the
 * `written` tables hold ROW EXCLUSIVE (a DELETE that matched nothing still
 * takes it), and every other heap in `before` is the one it was. The caller
 * rolls back on a refusal.
 */
export async function wipeWitness(
  db: Client,
  before: Awaited<ReturnType<typeof heapFilenodes>>,
  wiped: BoundRelation[],
  written: BoundRelation[],
) {
  const { rows } = await db.query<{ oid: string; mode: string }>(
    `SELECT l.relation::text AS oid, l.mode ${HELD} AND l.locktype = 'relation'
       AND l.mode IN ('AccessExclusiveLock', 'RowExclusiveLock')
       AND EXISTS (SELECT FROM pg_catalog.pg_class c
         WHERE c.oid = l.relation AND c.relkind IN ('r', 'p')
           AND c.relnamespace <> 'pg_catalog'::pg_catalog.regnamespace)`,
  );
  const exactly = (mode: string, relations: BoundRelation[]) =>
    JSON.stringify(
      rows
        .filter((row) => row.mode === mode)
        .map(({ oid }) => oid)
        .toSorted(),
    ) === JSON.stringify(relations.map(({ oid }) => oid).toSorted());
  if (!exactly("AccessExclusiveLock", wiped))
    refuse("The wipe did not lock exactly its targets.");
  if (!exactly("RowExclusiveLock", written))
    refuse("The cleanup did not lock exactly its tables.");
  const emptied = new Set(wiped.map(({ oid }) => oid));
  const after = await heapFilenodes(
    db,
    [...before.keys()].map((oid) => ({ oid })),
  );
  for (const relation of wiped) {
    const [was, now] = [before.get(relation.oid), after.get(relation.oid)];
    if (!was || !now || was === now)
      refuse(`${label(relation)} was not given a new heap.`);
  }
  for (const [oid, was] of before) {
    if (!emptied.has(oid) && (!was || after.get(oid) !== was))
      refuse("A heap outside the wipe changed.");
  }
}
