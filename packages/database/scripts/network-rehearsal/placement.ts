import type { Client } from "pg";
import { qualified, quote, RehearsalError, sqlState } from "./catalog.js";

// Bound checks for the placement record's consumers. Protection comes before
// proof: the caller's one transaction takes the schema locks, then the
// relation locks, and only then reads. Every read here is one READ COMMITTED
// statement, so its snapshot begins after the last lock; a repeatable-read
// snapshot predates the relation locks (the schema lock is itself a query)
// and is refused. Nothing here opens or ends a transaction.
//
// What a lock does not hold is read again inside the statement that depends
// on it. ACCESS SHARE, all a role with SELECT alone may take, makes a rewrite,
// a constraint, row-security or rule change, a rename, a move, a drop and
// becoming a child wait. It does not hold a child attached to the table, a
// foreign key, a trigger, or a new table in the schema: a read under it is
// true at its own statement and no later. A writer proves again, in its own
// transaction, under ACCESS EXCLUSIVE.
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
  /** Its foreign keys in both directions, triggers and inheritance edges. */
  edges: string;
  /** The membership hash of its schema. */
  members: string;
}

/** What `lockRelations` returns: the only thing a count accepts. A count
 * cannot see its own lock's age (its statement takes ACCESS SHARE itself). */
export interface LockedRelation extends BoundRelation {
  locked: LockMode;
}

const lockModes = {
  "ACCESS SHARE": "AccessShareLock",
  "ROW EXCLUSIVE": "RowExclusiveLock",
  "ACCESS EXCLUSIVE": "AccessExclusiveLock",
} as const;
export type LockMode = keyof typeof lockModes;

function refuse(reason: string): never {
  throw new RehearsalError(reason);
}

const label = ({ schema, name }: Pick<BoundRelation, "schema" | "name">) =>
  `${schema}.${name}`;

// pg_locks is not a snapshot: it shows what this backend holds now. A backend
// that runs a statement waits for no lock, so each of its rows is granted.
const MINE = `l.pid = pg_catalog.pg_backend_pid()
  AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d
    WHERE d.datname = pg_catalog.current_database())`;
const HELD = `FROM pg_catalog.pg_locks l WHERE ${MINE}`;
const SCHEMA_HELD = `${HELD} AND l.locktype = 'object'
  AND l.mode = 'AccessShareLock' AND l.objsubid = 0
  AND l.classid = 'pg_catalog.pg_namespace'::pg_catalog.regclass`;

// Catalog tables only, never a catalog function: a table is read through the
// statement's snapshot, as the rows counted beside it are; a function such as
// to_regclass or pg_relation_filenode can see a later catalog.
const MEMBERS = (namespace: string) =>
  `(SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_array(m.relname, m.oid::text) ORDER BY m.relname COLLATE "C")::text,
      'UTF8')), 'hex')
    FROM pg_catalog.pg_class m
    WHERE m.relkind IN ('r', 'p') AND m.relnamespace = ${namespace})`;
const EDGES = (oid: string) =>
  `pg_catalog.md5(pg_catalog.jsonb_build_array(
    (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(k) ORDER BY k.oid)
      FROM pg_catalog.pg_constraint k
      WHERE k.contype = 'f' AND ${oid} IN (k.conrelid, k.confrelid)),
    (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(g) ORDER BY g.oid)
      FROM pg_catalog.pg_trigger g WHERE g.tgrelid = ${oid}),
    (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(i) ORDER BY i.inhrelid, i.inhparent)
      FROM pg_catalog.pg_inherits i WHERE ${oid} IN (i.inhrelid, i.inhparent)))::text)`;

/** Refuses a transaction whose reads could predate its locks or hide rows. */
async function settled(db: Client) {
  const {
    rows: [setting],
  } = await db.query<{ isolation: string; rowSecurity: string }>(
    `SELECT pg_catalog.current_setting('transaction_isolation') AS isolation,
       pg_catalog.current_setting('row_security') AS "rowSecurity"`,
  );
  if (setting.isolation !== "read committed")
    refuse("Placement checks read after their locks: READ COMMITTED only.");
  if (setting.rowSecurity !== "off")
    refuse("Placement checks need row_security = off.");
}

/**
 * Takes the four schema-object locks, in order, and proves them. A table lock
 * alone lets `ALTER SCHEMA … RENAME` commit; these make it wait for the
 * transaction. `recorded` are the namespace OIDs the caller trusts.
 */
export async function lockSchemas(db: Client, recorded?: Namespaces) {
  await settled(db);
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
    `SELECT l.objid::text AS oid ${SCHEMA_HELD}`,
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

async function read(
  db: Client,
  tables: Pick<BoundRelation, "schema" | "name">[],
  mode?: LockMode,
) {
  await settled(db);
  const { rows } = await db.query<
    BoundRelation & { refusal: string | null; held: boolean }
  >(
    `SELECT w.schema, w.name, c.oid::text AS oid, c.reltype::text AS "rowType",
       n.oid::text AS namespace,
       (SELECT md5(pg_catalog.string_agg(pg_catalog.concat_ws(' ', a.attnum, a.attname,
           a.atttypid, a.atttypmod, a.attcollation, a.attnotnull), ',' ORDER BY a.attnum))
         FROM pg_catalog.pg_attribute a
         WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
       ${EDGES("c.oid")} AS edges, ${MEMBERS("n.oid")} AS members,
       EXISTS (SELECT ${HELD} AND l.locktype = 'relation' AND l.mode = $3
         AND l.relation = c.oid) AND EXISTS (SELECT ${SCHEMA_HELD} AND l.objid = n.oid) AS held,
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
    [
      tables.map(({ schema }) => schema),
      tables.map(({ name }) => name),
      mode ? lockModes[mode] : null,
    ],
  );
  return rows.map(({ refusal, ...relation }) =>
    refusal ? refuse(`${label(relation)} ${refusal}.`) : relation,
  );
}

/**
 * Reads what each named table is and refuses any shape whose `ONLY` read or
 * wipe would miss or hide rows: anything but a permanent ordinary table, row
 * security, a rule, and an inheritance or partition edge in either direction.
 * Read before the locks, it proves nothing yet: `lockRelations` does.
 */
export async function inventory(
  db: Client,
  tables: Pick<BoundRelation, "schema" | "name">[],
): Promise<BoundRelation[]> {
  return (await read(db, tables)).map(({ held: _, ...relation }) => relation);
}

/**
 * Locks an inventory in a fixed order, then reads it again, in a statement
 * that begins after the last lock, and refuses any difference from the
 * inventory or a name this backend holds no lock on. The inventory may come
 * from this transaction or from an earlier one. Needs `lockSchemas` first.
 */
export async function lockRelations(
  db: Client,
  relations: BoundRelation[],
  mode: LockMode,
): Promise<LockedRelation[]> {
  if (!Object.hasOwn(lockModes, mode)) refuse("Unsupported lock mode.");
  await settled(db);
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
  const live = await read(db, ordered, mode);
  for (const [index, relation] of ordered.entries()) {
    if (
      !live[index].held ||
      // The membership hash holds every name and OID of the schema.
      (["columns", "edges", "members"] as const).some(
        (field) => live[index][field] !== relation[field],
      )
    )
      refuse(`${label(relation)} is not the relation that was inventoried.`);
  }
  return relations.map((relation) => ({ ...relation, locked: mode }));
}

/** Per schema, a hash of its tables' names and OIDs: it survives a rewrite and
 * changes when a table enters, leaves or is exchanged. */
export async function membership(db: Client, namespaces: Namespaces) {
  await settled(db);
  const { rows } = await db.query<{ namespace: string; hash: string | null }>(
    `SELECT n::text AS namespace, ${MEMBERS("n")} AS hash FROM unnest($1::oid[]) AS n`,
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

/** Refuses a set that a foreign key outside it points into: wiping the set
 * would leave those rows without their parents. */
export async function refuseOutsideReferences(
  db: Client,
  relations: BoundRelation[],
) {
  await settled(db);
  const { rows } = await db.query(
    `SELECT FROM pg_catalog.pg_constraint k WHERE k.contype = 'f'
       AND k.confrelid = ANY($1::oid[]) AND NOT k.conrelid = ANY($1::oid[])`,
    [relations.map(({ oid }) => oid)],
  );
  if (rows.length) refuse("A foreign key outside the set points into it.");
}

/**
 * Counts rows of a locked relation: those whose `where` columns equal the
 * given values, per value of the `by` column when one is given. Columns are
 * quoted identifiers and values are bound. The one-row left join returns the
 * relation's row type even when nothing matches, so a zero is a read of the
 * inventoried heap and never a view or another table under its name. The same
 * statement reads again what the lock may not hold.
 */
export async function boundCounts(
  db: Client,
  relation: LockedRelation,
  { where = {}, by }: { where?: Record<string, string>; by?: string } = {},
) {
  await settled(db);
  const on = Object.keys(where).map(
    (column, index) => `r.${quote(column)} = $${index + 4}`,
  );
  const { rows } = await db
    .query<{
      type: string;
      key: string | null;
      count: string;
      current: boolean;
    }>(
      `SELECT pg_catalog.pg_typeof(r)::oid::text AS type,
         ${by ? `r.${quote(by)}::text` : "NULL"} AS key, count(r.tableoid)::text AS count,
         s.current
       FROM (SELECT ${EDGES("$1::oid")} = $2 AND ${MEMBERS(`(SELECT c.relnamespace
             FROM pg_catalog.pg_class c WHERE c.oid = $1::oid)`)} = $3 AS current) s
       LEFT JOIN ONLY ${qualified(relation.schema, relation.name)} r
         ON ${on.join(" AND ") || "true"}
       GROUP BY 1, 2, s.current ORDER BY 2`,
      [relation.oid, relation.edges, relation.members, ...Object.values(where)],
    )
    .catch((error) =>
      refuse(`${label(relation)} cannot be counted: ${sqlState(error)}.`),
    );
  if (!rows.length || rows.some(({ type }) => type !== relation.rowType))
    refuse(`${label(relation)} did not return its own row type.`);
  if (!rows[0].current)
    refuse(`${label(relation)} changed since its inventory.`);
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

export interface Wipe {
  /** Heaps and schema membership as they were before the first write. */
  filenodes: Awaited<ReturnType<typeof heapFilenodes>>;
  namespaces: Namespaces;
  members: Namespaces;
  wiped: BoundRelation[];
  written: BoundRelation[];
}

/**
 * The wipe contract, checked after the writes and before COMMIT: exactly the
 * `wiped` tables hold ACCESS EXCLUSIVE and have a new heap, exactly the
 * `written` tables hold ROW EXCLUSIVE (a DELETE that matched nothing still
 * takes it), no table holds another write or definition lock, no relation
 * this transaction locked is gone, every other heap in `filenodes` is the one
 * it was, and no table entered or left a schema. The caller rolls back on a
 * refusal, and calls `refuseOutsideReferences` under its ACCESS EXCLUSIVE
 * locks before the TRUNCATE.
 */
export async function wipeWitness(
  db: Client,
  { filenodes, namespaces, members, wiped, written }: Wipe,
) {
  await settled(db);
  // A relation dropped here keeps its lock and loses its pg_class row.
  const { rows } = await db.query<{
    oid: string;
    mode: string;
    gone: boolean;
  }>(
    `SELECT l.relation::text AS oid, l.mode, c.oid IS NULL AS gone
     FROM pg_catalog.pg_locks l LEFT JOIN pg_catalog.pg_class c ON c.oid = l.relation
     WHERE ${MINE} AND l.locktype = 'relation'
       AND l.mode NOT IN ('AccessShareLock', 'RowShareLock')
       AND (c.oid IS NULL OR c.relkind IN ('r', 'p')
         AND c.relnamespace <> 'pg_catalog'::pg_catalog.regnamespace)`,
  );
  if (rows.some(({ gone }) => gone))
    refuse("The wipe's transaction dropped a relation.");
  // A wiped table holds ACCESS EXCLUSIVE (TRUNCATE adds a SHARE lock of its
  // own); any other table holds ROW EXCLUSIVE alone, and only if written.
  const emptied = new Set(wiped.map(({ oid }) => oid));
  const cleaned = new Set(written.map(({ oid }) => oid));
  const taken = (mode: string) =>
    new Set(rows.filter((row) => row.mode === mode).map(({ oid }) => oid));
  const exclusive = taken("AccessExclusiveLock");
  const writing = taken("RowExclusiveLock");
  if (
    [...emptied].some((oid) => !exclusive.has(oid)) ||
    [...cleaned].some((oid) => !writing.has(oid)) ||
    rows.some(
      ({ oid, mode }) =>
        !emptied.has(oid) && !(cleaned.has(oid) && mode === "RowExclusiveLock"),
    )
  )
    refuse("The wipe did not lock exactly its targets and cleanup tables.");
  const after = await heapFilenodes(
    db,
    [...filenodes.keys()].map((oid) => ({ oid })),
  );
  for (const relation of wiped) {
    const [was, now] = [filenodes.get(relation.oid), after.get(relation.oid)];
    if (!was || !now || was === now)
      refuse(`${label(relation)} was not given a new heap.`);
  }
  for (const [oid, was] of filenodes) {
    if (!emptied.has(oid) && (!was || after.get(oid) !== was))
      refuse("A heap outside the wipe changed.");
  }
  if (
    JSON.stringify(await membership(db, namespaces)) !== JSON.stringify(members)
  )
    refuse("A table entered or left a schema during the wipe.");
}
