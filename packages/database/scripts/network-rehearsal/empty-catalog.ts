import type { Client } from "pg";
import { digest, quote, RehearsalError, sqlState } from "./catalog.js";
import type { Destination } from "./destination.js";
import { connection, disconnect } from "./runner.js";

// 16384 is PostgreSQL's FirstNormalObjectId; every object created by initdb has a lower OID.
const FIRST_NORMAL_OBJECT_ID = 16384;
// initdb sets schema public's access list to pg_database_owner=UC and PUBLIC=U.
const INITDB_PUBLIC_ACL =
  "{pg_database_owner=UC/pg_database_owner,=U/pg_database_owner}";
const eq = "OPERATOR(pg_catalog.=)";

export interface CatalogSnapshot {
  catalogs: Record<string, { builtin: number; user: number }>;
  publicOwner: string | null;
  publicAcl: string | null;
  databaseOwnerOid: string;
  shared: Record<string, number>;
  preparedXacts: number;
  logicalReplicationSlots: number;
  serverVersionNum: string;
  databaseName: string;
  searchPath: string;
  lockHeld: boolean;
  xid: string | null;
}

export interface DiscoveredCatalogs {
  local: string[];
  shared: { name: string; column: string }[];
}

const CATALOG_LIST_SQL = `SELECT * FROM (
SELECT 'local'::pg_catalog.text AS kind, c.relname::pg_catalog.text AS name, NULL::pg_catalog.text AS col,
  true AS supported, pg_catalog.has_table_privilege(c.oid, 'SELECT'::pg_catalog.text) AS readable
FROM pg_catalog.pg_class c
WHERE c.relnamespace ${eq} 'pg_catalog'::pg_catalog.regnamespace AND c.relkind ${eq} 'r'::pg_catalog."char" AND NOT c.relisshared
  AND EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid ${eq} c.oid
    AND a.attname ${eq} 'oid'::pg_catalog.name AND a.atttypid ${eq} 'pg_catalog.oid'::pg_catalog.regtype AND NOT a.attisdropped)
UNION ALL
SELECT 'shared'::pg_catalog.text AS kind, c.relname::pg_catalog.text AS name, fk.fkcols[1]::pg_catalog.text AS col,
  (c.relnamespace ${eq} 'pg_catalog'::pg_catalog.regnamespace AND c.relisshared AND NOT fk.is_array
    AND pg_catalog.array_length(fk.fkcols, 1) ${eq} 1) AS supported,
  pg_catalog.has_table_privilege(c.oid, 'SELECT'::pg_catalog.text) AS readable
FROM pg_catalog.pg_get_catalog_foreign_keys() fk JOIN pg_catalog.pg_class c ON c.oid ${eq} fk.fktable
WHERE fk.pktable ${eq} 'pg_catalog.pg_database'::pg_catalog.regclass
UNION ALL
SELECT 'fixed'::pg_catalog.text AS kind, c.relname::pg_catalog.text AS name, NULL::pg_catalog.text AS col,
  true AS supported, pg_catalog.has_table_privilege(c.oid, 'SELECT'::pg_catalog.text) AS readable
FROM pg_catalog.pg_class c
WHERE c.relnamespace ${eq} 'pg_catalog'::pg_catalog.regnamespace
  AND c.relname ${eq} ANY(ARRAY['pg_shdescription','pg_shseclabel','pg_prepared_xacts','pg_replication_slots']::pg_catalog.name[])
) s ORDER BY s.kind COLLATE pg_catalog."C", s.name COLLATE pg_catalog."C"`;

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const sortedUnion = (...lists: string[][]) => [...new Set(lists.flat())].sort();

export function serverEndpoint(conn: { host: string; port: number }): string {
  const { host, port } = conn;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new RehearsalError("Template is not a clean twin: endpoint differs.");
  const lower = host.toLowerCase();
  const key =
    lower.includes(":") && !lower.startsWith("[") ? `[${lower}]` : lower;
  return digest(JSON.stringify([key, String(port)]));
}

function buildCatalogSnapshotSQL(
  catalogs: DiscoveredCatalogs,
  options: { withRoots: boolean; includeXid: boolean },
) {
  const rootsSql = options.withRoots
    ? `SELECT 'pg_catalog.pg_namespace'::pg_catalog.regclass::pg_catalog.oid, n.oid
       FROM pg_catalog.pg_namespace n WHERE n.nspname ${eq} ANY($1::pg_catalog.name[])
       UNION ALL SELECT 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, $2::pg_catalog.oid`
    : "SELECT NULL::pg_catalog.oid, NULL::pg_catalog.oid WHERE false";
  const unions = catalogs.local
    .map(
      (name) =>
        `SELECT ${literal(name)}::pg_catalog.text AS catalog,
      pg_catalog.count(*) FILTER (WHERE t.oid OPERATOR(pg_catalog.<) ${FIRST_NORMAL_OBJECT_ID}::pg_catalog.oid)::pg_catalog.int8 AS builtin,
      pg_catalog.count(*) FILTER (WHERE t.oid OPERATOR(pg_catalog.>=) ${FIRST_NORMAL_OBJECT_ID}::pg_catalog.oid
        AND NOT EXISTS (SELECT FROM ours o WHERE o.classid ${eq} t.tableoid AND o.objid ${eq} t.oid))::pg_catalog.int8 AS "user"
      FROM pg_catalog.${quote(name)} t`,
    )
    .join(" UNION ALL ");
  const sharedFields = [
    ...catalogs.shared.map(({ name, column }) => {
      const key =
        catalogs.shared.filter((e) => e.name === name).length > 1
          ? `${name}.${column}`
          : name;
      const own =
        name === "pg_shdepend"
          ? ` AND NOT EXISTS (SELECT FROM ours o WHERE o.classid ${eq} t.classid AND o.objid ${eq} t.objid)`
          : "";
      return `${literal(key)}, (SELECT pg_catalog.count(*)::pg_catalog.int8 FROM pg_catalog.${quote(name)} t, db WHERE t.${quote(column)} ${eq} db.oid${own})`;
    }),
    `'pg_shdescription', (SELECT pg_catalog.count(*)::pg_catalog.int8 FROM pg_catalog.pg_shdescription d, db WHERE d.classoid ${eq} 'pg_catalog.pg_database'::pg_catalog.regclass AND d.objoid ${eq} db.oid)`,
    `'pg_shseclabel', (SELECT pg_catalog.count(*)::pg_catalog.int8 FROM pg_catalog.pg_shseclabel l, db WHERE l.classoid ${eq} 'pg_catalog.pg_database'::pg_catalog.regclass AND l.objoid ${eq} db.oid)`,
  ].join(",\n    ");
  return `WITH RECURSIVE
  db AS MATERIALIZED (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname ${eq} pg_catalog.current_database()),
  roots(classid, objid) AS (${rootsSql}),
  ours(classid, objid) AS (
    SELECT r.classid, r.objid FROM roots r
    UNION SELECT d.classid, d.objid FROM pg_catalog.pg_depend d
      JOIN ours o ON d.refclassid ${eq} o.classid AND d.refobjid ${eq} o.objid),
  catalogs AS (${unions}),
  pub AS (SELECT n.nspowner::pg_catalog.text AS owner, n.nspacl::pg_catalog.text AS acl
    FROM pg_catalog.pg_namespace n WHERE n.nspname ${eq} 'public'::pg_catalog.name)
SELECT
  (SELECT pg_catalog.jsonb_object_agg(c.catalog, pg_catalog.jsonb_build_object('builtin', c.builtin, 'user', c."user")) FROM catalogs c) AS catalogs,
  (SELECT pub.owner FROM pub) AS "publicOwner", (SELECT pub.acl FROM pub) AS "publicAcl",
  'pg_database_owner'::pg_catalog.regrole::pg_catalog.oid::pg_catalog.text AS "databaseOwnerOid",
  pg_catalog.jsonb_build_object(
    ${sharedFields}
  ) AS shared,
  (SELECT pg_catalog.count(*)::pg_catalog.int4 FROM pg_catalog.pg_prepared_xacts p WHERE p.database ${eq} pg_catalog.current_database()) AS "preparedXacts",
  (SELECT pg_catalog.count(*)::pg_catalog.int4 FROM pg_catalog.pg_replication_slots s WHERE s.database ${eq} pg_catalog.current_database() AND s.slot_type ${eq} 'logical'::pg_catalog.text) AS "logicalReplicationSlots",
  pg_catalog.current_setting('server_version_num') AS "serverVersionNum",
  pg_catalog.current_database()::pg_catalog.text AS "databaseName",
  pg_catalog.current_setting('search_path') AS "searchPath",
  EXISTS (SELECT FROM pg_catalog.pg_locks l, db
    WHERE l.locktype ${eq} 'advisory'::pg_catalog.text AND l.database ${eq} db.oid
      AND l.classid ${eq} 40::pg_catalog.oid AND l.objid ${eq} 45::pg_catalog.oid AND l.objsubid ${eq} 2::pg_catalog.int2
      AND l.pid ${eq} pg_catalog.pg_backend_pid() AND l.mode ${eq} 'ExclusiveLock'::pg_catalog.text AND l.granted) AS "lockHeld",
  ${options.includeXid ? "pg_catalog.pg_current_xact_id()::pg_catalog.text" : "NULL::pg_catalog.text"} AS xid`;
}

export async function listCatalogs(db: Client): Promise<DiscoveredCatalogs> {
  const { rows } = await db.query<{
    kind: "local" | "shared" | "fixed";
    name: string;
    col: string | null;
    supported: boolean;
    readable: boolean;
  }>(CATALOG_LIST_SQL);
  const local: string[] = [];
  const shared: { name: string; column: string }[] = [];
  let fixedCount = 0;
  for (const r of rows) {
    if (!r.readable)
      throw new RehearsalError(`Catalog check cannot read ${r.name}.`);
    if (r.kind === "local") local.push(r.name);
    else if (r.kind === "shared") {
      if (!r.supported || !r.col)
        throw new RehearsalError(`Unsupported shared catalog: ${r.name}.`);
      shared.push({ name: r.name, column: r.col });
    } else fixedCount++;
  }
  if (!local.length || !shared.length || fixedCount !== 4)
    throw new RehearsalError("System catalogs incomplete.");
  return { local, shared };
}

export async function readCatalogSnapshot(
  db: Client,
  catalogs: DiscoveredCatalogs,
  options: {
    roots?: { schemas: readonly string[]; recordOid: string };
    includeXid?: boolean;
  } = {},
): Promise<CatalogSnapshot> {
  const sql = buildCatalogSnapshotSQL(catalogs, {
    withRoots: Boolean(options.roots),
    includeXid: Boolean(options.includeXid),
  });
  const params = options.roots
    ? [options.roots.schemas, options.roots.recordOid]
    : [];
  return (await db.query<CatalogSnapshot>(sql, params)).rows[0];
}

export async function readTemplateCatalog(
  template: Pick<Destination, "pgConfig">,
): Promise<{ snapshot: CatalogSnapshot; endpoint: string }> {
  const db = connection(template.pgConfig, true);
  const endpoint = serverEndpoint(db);
  try {
    await db.connect();
    await db.query("SET search_path = pg_catalog");
    await db.query("BEGIN READ ONLY");
    try {
      await db.query("SET LOCAL row_security = off");
      return {
        snapshot: await readCatalogSnapshot(db, await listCatalogs(db)),
        endpoint,
      };
    } finally {
      await db.query("ROLLBACK").catch(() => {});
    }
  } catch (error) {
    if (error instanceof RehearsalError) throw error;
    throw new RehearsalError(
      `Template is not a clean twin: ${sqlState(error)}.`,
    );
  } finally {
    await disconnect(db);
  }
}

export function clean(snapshot: CatalogSnapshot): string | undefined {
  const names = Object.keys(snapshot.catalogs).sort();
  if (!names.length) return "pg_class";
  for (const name of names) if (snapshot.catalogs[name].user !== 0) return name;
  const lo = snapshot.catalogs.pg_largeobject_metadata;
  if (!lo || lo.builtin !== 0 || lo.user !== 0)
    return "pg_largeobject_metadata";
  if (
    snapshot.publicOwner === null ||
    snapshot.publicOwner !== snapshot.databaseOwnerOid ||
    snapshot.publicAcl !== INITDB_PUBLIC_ACL
  )
    return "pg_namespace";
  for (const name of sortedUnion(Object.keys(snapshot.shared), [
    "pg_shdescription",
    "pg_shseclabel",
  ]))
    if (snapshot.shared[name] !== 0) return name;
  if (snapshot.preparedXacts !== 0) return "pg_prepared_xacts";
  if (snapshot.logicalReplicationSlots !== 0) return "pg_replication_slots";
  return undefined;
}

export function compareEmptyCatalog(
  target: CatalogSnapshot,
  template: CatalogSnapshot,
  endpoints: { target: string; template: string },
) {
  const twin = (reason: string): never => {
    throw new RehearsalError(`Template is not a clean twin: ${reason}.`);
  };
  const notEmpty = (name: string): never => {
    throw new RehearsalError(`Database is not empty: ${name}.`);
  };
  if (endpoints.target !== endpoints.template) twin("endpoint differs");
  if (template.searchPath !== "pg_catalog") twin("search path differs");
  const templateIssue = clean(template);
  if (templateIssue) twin(templateIssue);
  if (template.databaseName === target.databaseName) twin("same database");
  if (template.serverVersionNum !== target.serverVersionNum)
    twin("server version differs");
  if (!target.lockHeld || target.searchPath !== "pg_catalog")
    throw new RehearsalError("Placement lock and catalog path required.");
  const targetIssue = clean(target);
  if (targetIssue) notEmpty(targetIssue);
  for (const name of sortedUnion(
    Object.keys(target.catalogs),
    Object.keys(template.catalogs),
  )) {
    const a = target.catalogs[name];
    const b = template.catalogs[name];
    if (!a || !b || a.builtin !== b.builtin) notEmpty(name);
  }
  for (const name of sortedUnion(
    Object.keys(target.shared),
    Object.keys(template.shared),
  ))
    if (!(name in target.shared) || !(name in template.shared)) notEmpty(name);
}
