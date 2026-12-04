import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import {
  type CatalogBaseKind,
  type CatalogObject,
  catalogKindHolders,
  equivalent,
  type KindRule,
  networkTables,
  qualified,
  quote,
  RehearsalError,
  readCatalog,
  readSplitCatalog,
  requiredKind,
  sharedObjects,
  sqlState,
  userSchemas,
} from "./catalog.js";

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
// transaction, under ACCESS EXCLUSIVE; its witness is built with the writer.
export const placementSchemas = [
  "public",
  "shared",
  "mainnet",
  "preprod",
] as const;
export type PlacementSchema = (typeof placementSchemas)[number];
export type Namespaces = Record<PlacementSchema, string>;

type RelationKind = ReturnType<typeof requiredKind>;
interface PlacementRelation {
  schema: PlacementSchema;
  name: string;
  /** Existing placement readers require an ordinary heap by default. */
  kind?: RelationKind;
}

export interface BoundRelation {
  schema: PlacementSchema;
  name: string;
  kind: RelationKind;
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

export function lockModeName(mode: LockMode): string | null {
  return Object.hasOwn(lockModes, mode) ? lockModes[mode] : null;
}

export interface PlacementBinding<N = Namespaces> {
  namespaces: N;
  relations: LockedRelation[];
}

export interface ProtectedLayout<N = Namespaces> extends PlacementBinding<N> {
  catalog: CatalogObject[];
}

export function catalogRowHolder(row: CatalogObject, uncommittedMove = false) {
  const created = (reason: string) => ({
    category: "created" as const,
    schema: row.schema,
    reason,
  });
  const refused = (reason: string) => ({
    category: "refused" as const,
    reason,
  });
  if (row.kind.startsWith("unsupported "))
    return refused("unsupported catalog kind");
  const rule: KindRule | undefined =
    catalogKindHolders[row.kind as CatalogBaseKind];
  if (!rule) refuse(`Catalog kind ${row.kind} has no declared holder.`);
  if (rule[0] === "refused") return refused("refused before DDL");
  if (rule[0] === "locked") {
    const [, lock, targetClass, parent] = rule;
    if (uncommittedMove && row.schema === "preprod")
      return created("created in preprod");
    return {
      category: "locked" as const,
      lock,
      targetClass,
      schema: row.schema,
      name: parent ? row.table : row.name,
    };
  }
  const [, reason, pinLock, schemaNamed, createdIfSplit] = rule;
  if (uncommittedMove && createdIfSplit && row.schema !== "public")
    return created("created in move");
  return {
    category: "class2" as const,
    ...(pinLock && { pinLock }),
    schema: row.schema,
    name: schemaNamed ? row.schema : row.name,
    reason,
    refusalSite: "runner.ts post-commit compareInventory",
  };
}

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
 * Takes the requested schema-object locks in placement order and proves them. A table lock
 * alone lets `ALTER SCHEMA … RENAME` commit; these make it wait for the
 * transaction. `recorded` are the namespace OIDs the caller trusts.
 */
export function lockSchemas(
  db: Client,
  recorded?: Namespaces,
): Promise<Namespaces>;
export function lockSchemas(
  db: Client,
  recorded: Partial<Namespaces> | undefined,
  schemas: readonly PlacementSchema[],
): Promise<Partial<Namespaces>>;
export async function lockSchemas(
  db: Client,
  recorded?: Partial<Namespaces>,
  schemas: readonly PlacementSchema[] = placementSchemas,
) {
  await settled(db);
  const requested = placementSchemas.filter((schema) =>
    schemas.includes(schema),
  );
  if (
    !requested.length ||
    schemas.some((schema) => !requested.includes(schema))
  )
    refuse("A nonempty set of placement schemas is required.");
  const locked: Partial<Namespaces> = {};
  for (const schema of requested) {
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
  for (const schema of requested) {
    const oid = locked[schema];
    if (!oid || !held.has(oid))
      refuse(`Schema ${schema} has no granted lock witness.`);
    if (recorded && recorded[schema] !== locked[schema])
      refuse(`Schema ${schema} is not the recorded namespace.`);
  }
  return locked;
}

async function read(db: Client, tables: PlacementRelation[], mode?: LockMode) {
  await settled(db);
  const { rows } = await db.query<
    BoundRelation & { refusal: string | null; held: boolean }
  >(
    `SELECT w.schema, w.name, w.kind, c.oid::text AS oid, c.reltype::text AS "rowType",
       n.oid::text AS namespace,
       (SELECT md5(pg_catalog.string_agg(pg_catalog.concat_ws(' ', a.attnum, a.attname,
           a.atttypid, a.atttypmod, a.attcollation, a.attnotnull), ',' ORDER BY a.attnum))
         FROM pg_catalog.pg_attribute a
         WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
       ${EDGES("c.oid")} AS edges, ${MEMBERS("n.oid")} AS members,
       EXISTS (SELECT ${HELD} AND l.locktype = 'relation' AND l.mode =
         CASE WHEN w.kind = 'sequence' THEN 'AccessShareLock' ELSE $3 END
         AND l.relation = c.oid) AND EXISTS (SELECT ${SCHEMA_HELD} AND l.objid = n.oid) AS held,
       CASE WHEN c.oid IS NULL THEN 'is missing'
         WHEN w.kind = 'table' AND c.relkind <> 'r' THEN 'is not an ordinary table'
         WHEN w.kind = 'view' AND c.relkind <> 'v' THEN 'is not a view'
         WHEN w.kind = 'sequence' AND c.relkind <> 'S' THEN 'is not a sequence'
         WHEN w.kind IS NULL OR w.kind NOT IN ('table', 'view', 'sequence') THEN 'has an unknown required kind'
         WHEN c.relpersistence <> 'p' THEN 'is not permanent'
         WHEN c.relrowsecurity OR c.relforcerowsecurity THEN 'has row security'
         WHEN EXISTS (SELECT FROM pg_catalog.pg_rewrite r WHERE r.ev_class = c.oid
           AND NOT (c.relkind = 'v' AND r.rulename = '_RETURN' AND r.ev_type = '1'))
           THEN 'has a rule'
         WHEN c.relispartition OR EXISTS (SELECT FROM pg_catalog.pg_inherits i
           WHERE c.oid IN (i.inhrelid, i.inhparent)) THEN 'has an inheritance or partition edge'
       END AS refusal
     FROM unnest($1::text[], $2::text[], $4::text[]) WITH ORDINALITY AS w(schema, name, kind, position)
     LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = w.schema
     LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = w.name
     ORDER BY w.position`,
    [
      tables.map(({ schema }) => schema),
      tables.map(({ name }) => name),
      mode ? lockModes[mode] : null,
      tables.map(({ kind = "table" }) => kind),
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
 * A caller may explicitly request a permanent sequence or a view with only
 * its SELECT rule. Read before the locks, it proves nothing yet: `lockRelations` does.
 */
export async function inventory(
  db: Client,
  tables: PlacementRelation[],
): Promise<BoundRelation[]> {
  return (await read(db, tables)).map(({ held: _, ...relation }) => relation);
}

/**
 * Locks an inventory in a fixed order, then reads it again, in a statement
 * that begins after the last lock, and refuses any difference from the
 * inventory or a name this backend holds no lock on. The inventory may come
 * from this transaction or from an earlier one. Needs `lockSchemas` first.
 * Returns the binding it read under the locks.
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
      if (relation.kind === "sequence") {
        // Preparing the zero-row read pins the relation without planning or
        // evaluating a view that replaced it. The lock outlives DEALLOCATE.
        const pin = quote(`sequence_${randomUUID()}`);
        await db.query(
          `PREPARE ${pin} AS SELECT FROM ONLY ${name(relation)} LIMIT 0; DEALLOCATE ${pin}`,
        );
      } else {
        await db.query(`LOCK TABLE ONLY ${name(relation)} IN ${mode} MODE`);
      }
    } catch (error) {
      refuse(`${label(relation)} cannot be locked: ${sqlState(error)}.`);
    }
  }
  const live = await read(db, relations, mode);
  return relations.map((relation, index) => {
    const { held, ...now } = live[index];
    if (
      !held ||
      // For a sequence or a view, comparing OIDs is the identity check.
      (
        ["oid", "rowType", "namespace", "columns", "edges", "members"] as const
      ).some((field) => now[field] !== relation[field])
    )
      refuse(`${label(relation)} is not the relation that was inventoried.`);
    // What was read under the locks, not what the caller brought.
    return { ...now, locked: now.kind === "sequence" ? "ACCESS SHARE" : mode };
  });
}

export async function assertUserSchemas(
  db: Client,
  expected: readonly string[],
) {
  const found = await userSchemas(db);
  if (!equivalent(found, expected))
    refuse(
      `Expected schemas ${expected.join(", ")}. Found ${found.join(", ")}.`,
    );
}

type LockTarget = {
  kind: string;
  id: string;
  ddl: string;
  labels: string[] | null;
  fp: string;
  held: boolean;
};

const NOT_EXT = (cls: string, id: string) =>
  `NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.${cls}'::pg_catalog.regclass AND d.objid = ${id} AND d.deptype = 'e')`;
const REL_AE = `EXISTS (SELECT ${HELD} AND l.granted AND l.locktype = 'relation' AND l.relation = c.oid AND l.mode = 'AccessExclusiveLock')`;

const LOCK_TARGETS = `
SELECT * FROM (
  SELECT 'extension' AS kind, e.extname::text AS id, '' AS ddl, NULL::text[] AS labels, e.oid::text AS fp,
    EXISTS (SELECT ${HELD} AND l.granted AND l.locktype = 'object' AND l.classid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND l.objid = e.oid AND l.mode = 'AccessShareLock') AS held
  FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace WHERE n.nspname = ANY($1::text[])
  UNION ALL
  SELECT 'sequence', n.nspname || '.' || c.relname,
    CASE WHEN own.rel IS NULL THEN pg_catalog.format('ALTER SEQUENCE %I.%I SET SCHEMA %I', n.nspname, c.relname, n.nspname)
      ELSE pg_catalog.format('ALTER TABLE %I.%I SET SCHEMA %I', own.nsp, own.rel, own.nsp) END,
    NULL, pg_catalog.md5(pg_catalog.concat_ws('|', c.oid::text, c.relowner::text, c.relacl::text, pg_catalog.obj_description(c.oid, 'pg_class'), pg_catalog.to_jsonb(s)::text, own.nsp, own.rel)), ${REL_AE}
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_sequence s ON s.seqrelid = c.oid
  LEFT JOIN LATERAL (SELECT ns.nspname AS nsp, t.relname AS rel FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_class t ON t.oid = d.refobjid JOIN pg_catalog.pg_namespace ns ON ns.oid = t.relnamespace
    WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i') LIMIT 1) own ON true
  WHERE n.nspname = ANY($1::text[]) AND c.relkind = 'S' AND ${NOT_EXT("pg_class", "c.oid")}
  UNION ALL
  SELECT 'index', n.nspname || '.' || c.relname, pg_catalog.format('ALTER INDEX %I.%I SET TABLESPACE %I', n.nspname, c.relname, coalesce(ts.spcname, 'pg_default')),
    NULL, pg_catalog.md5(pg_catalog.concat_ws('|', c.oid::text, i.indrelid::text, i.indisvalid::text, i.indisready::text, pg_catalog.obj_description(c.oid, 'pg_class'))), ${REL_AE}
  FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_index i ON i.indexrelid = c.oid LEFT JOIN pg_catalog.pg_tablespace ts ON ts.oid = c.reltablespace
  WHERE n.nspname = ANY($1::text[]) AND c.relkind = 'i' AND ${NOT_EXT("pg_class", "c.oid")}
  UNION ALL
  SELECT 'function', n.nspname || '.' || p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')',
    pg_catalog.format('ALTER FUNCTION %I.%I(%s) SET SCHEMA %I', n.nspname, p.proname, pg_catalog.oidvectortypes(p.proargtypes), n.nspname),
    NULL, pg_catalog.md5(pg_catalog.concat_ws('|', p.oid::text, p.prosrc, p.proconfig::text, p.proowner::text, p.proacl::text, pg_catalog.obj_description(p.oid, 'pg_proc'))),
    EXISTS (SELECT ${HELD} AND l.granted AND l.locktype = 'object' AND l.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND l.objid = p.oid AND l.mode = 'AccessExclusiveLock')
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = ANY($1::text[]) AND p.prokind = 'f' AND ${NOT_EXT("pg_proc", "p.oid")}
  UNION ALL
  SELECT 'enum', n.nspname || '.' || t.typname, pg_catalog.format('%I.%I', n.nspname, t.typname),
    coalesce(ARRAY(SELECT e.enumlabel::text FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder), '{}'::text[]),
    pg_catalog.md5(pg_catalog.concat_ws('|', t.oid::text, t.typowner::text, t.typacl::text, pg_catalog.obj_description(t.oid, 'pg_type'))),
    EXISTS (SELECT ${HELD} AND l.granted AND l.locktype = 'object' AND l.classid = 'pg_catalog.pg_type'::pg_catalog.regclass AND l.objid = t.oid AND l.mode IN ('ExclusiveLock', 'AccessExclusiveLock'))
  FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname = ANY($1::text[]) AND t.typtype = 'e' AND ${NOT_EXT("pg_type", "t.oid")}
) items ORDER BY kind COLLATE "C", id COLLATE "C"`;

async function lockCatalogObjects(
  db: Client,
  schemas: readonly string[],
  layout: "public" | "split",
  time: <T>(name: string, run: () => Promise<T>) => Promise<T>,
) {
  const { rows: before } = await db.query<LockTarget>(LOCK_TARGETS, [schemas]);
  for (const row of before) {
    if (row.kind === "enum" && !row.labels?.length)
      refuse(`Enum ${row.id} has no labels to pin.`);
  }
  await time(`Lock ${layout} catalog objects`, async () => {
    try {
      for (const row of before.filter((r) => r.kind === "extension")) {
        await db.query(
          "SELECT pg_catalog.pg_get_object_address('extension', ARRAY[$1::text], ARRAY[]::text[])",
          [row.id],
        );
      }
      const ddl = before
        .filter((r) => r.ddl && r.kind !== "enum")
        .map((r) => r.ddl);
      if (ddl.length) await db.query(ddl.join("; "));
      for (const row of before.filter((r) => r.kind === "enum")) {
        const first = `'${row.labels![0].replaceAll("'", "''")}'`;
        await db.query(
          `ALTER TYPE ${row.ddl} ADD VALUE IF NOT EXISTS ${first}`,
        );
      }
    } catch (error) {
      refuse(
        `Catalog objects in ${layout} cannot be locked: ${sqlState(error)}.`,
      );
    }
  });
  const { rows: after } = await db.query<LockTarget>(LOCK_TARGETS, [schemas]);
  if (after.length !== before.length)
    refuse(`Catalog object count changed during ${layout} lock.`);
  for (let i = 0; i < before.length; i++) {
    const { held: _, ...was } = before[i];
    const { held, ...now } = after[i];
    if (!held || !equivalent(was, now))
      refuse(
        `${before[i].id} is not the ${before[i].kind} that was inventoried.`,
      );
  }
}

function placementRelations(
  schemas: readonly PlacementSchema[],
): PlacementRelation[] {
  const toRel =
    (schema: PlacementSchema) =>
    (name: string): PlacementRelation => ({
      schema,
      name,
      kind: requiredKind(name),
    });
  const ledger: PlacementRelation[] = schemas.includes("public")
    ? [{ schema: "public", name: "_prisma_migrations", kind: "table" }]
    : [];
  if (!schemas.includes("shared")) {
    return [
      ...ledger,
      ...[...networkTables, ...sharedObjects].sort().map(toRel("public")),
    ];
  }
  return [
    ...ledger,
    ...[...sharedObjects].sort().map(toRel("shared")),
    ...[...networkTables]
      .sort()
      .flatMap((n) => [toRel("mainnet")(n), toRel("preprod")(n)]),
  ];
}

export async function protect<L extends "public" | "split">(
  db: Client,
  layout: L,
  expected?: PlacementBinding<
    L extends "public" ? Partial<Namespaces> : Namespaces
  >,
  time: <T>(name: string, run: () => Promise<T>) => Promise<T> = (_, run) =>
    run(),
): Promise<
  ProtectedLayout<L extends "public" ? Partial<Namespaces> : Namespaces>
> {
  await settled(db);
  const schemas: readonly PlacementSchema[] =
    layout === "public" ? ["public"] : placementSchemas;
  const namespaces = await lockSchemas(db, expected?.namespaces, schemas);
  const planned = placementRelations(schemas);
  const current = await inventory(db, planned);
  let targets: BoundRelation[] = current;
  if (expected) {
    const byKey = new Map(expected.relations.map((r) => [label(r), r]));
    if (
      byKey.size !== planned.length ||
      planned.some((p) => byKey.get(label(p))?.kind !== p.kind)
    )
      refuse("Expected placement relations do not match the layout.");
    targets = planned.map((p) => byKey.get(label(p))!);
  }
  const relations = await time(`Lock ${layout} placement objects`, () =>
    lockRelations(db, targets, "ACCESS EXCLUSIVE"),
  );
  await lockCatalogObjects(db, schemas, layout, time);
  await assertUserSchemas(db, [...schemas].sort());
  const catalog =
    schemas.length === 1
      ? await readCatalog(db, [...schemas])
      : await readSplitCatalog(db, schemas);
  return { namespaces, relations, catalog } as never;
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
  if (relation.kind !== "table")
    refuse(`${label(relation)} is not an ordinary table.`);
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
