import type { Client } from "pg";
import { quote, RehearsalError, sqlState } from "./catalog.js";
import type { Destination } from "./destination.js";
import { connection, disconnect } from "./runner.js";

// 16384 is PostgreSQL's FirstNormalObjectId; every object created by initdb has a lower OID.
const FIRST_NORMAL_OBJECT_ID = 16384;
const SHARED_CATALOGS = [
  "pg_shdepend",
  "pg_db_role_setting",
  "pg_shdescription",
  "pg_shseclabel",
] as const;
const eq = "OPERATOR(pg_catalog.=)";

type SharedCatalog = (typeof SHARED_CATALOGS)[number];

export interface CatalogSnapshot {
  catalogs: Record<string, { builtin: number; user: number }>;
  publicOwner: string | null;
  publicAcl: string | null;
  shared: Record<SharedCatalog, number>;
  serverVersionNum: string;
  databaseName: string;
  searchPath: string;
  lockHeld: boolean;
  xid: string | null;
}

export interface BootstrapRoots {
  schemas: readonly string[];
  recordOid: string;
}

const CATALOG_LIST_SQL = `SELECT c.relname::pg_catalog.text AS name
FROM pg_catalog.pg_class c
WHERE c.relnamespace ${eq} 'pg_catalog'::pg_catalog.regnamespace
  AND c.relkind ${eq} 'r'::pg_catalog."char" AND NOT c.relisshared
  AND EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid ${eq} c.oid
    AND a.attname ${eq} 'oid'::pg_catalog.name AND a.atttypid ${eq} 'pg_catalog.oid'::pg_catalog.regtype AND NOT a.attisdropped)
ORDER BY c.relname::pg_catalog.text COLLATE pg_catalog."C"`;

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

function buildCatalogSnapshotSQL(
  catalogs: readonly string[],
  options: { withRoots: boolean; includeXid: boolean },
) {
  const rootsSql = options.withRoots
    ? `SELECT 'pg_catalog.pg_namespace'::pg_catalog.regclass::pg_catalog.oid, n.oid
       FROM pg_catalog.pg_namespace n WHERE n.nspname ${eq} ANY($1::pg_catalog.name[])
       UNION ALL SELECT 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, $2::pg_catalog.oid`
    : "SELECT NULL::pg_catalog.oid, NULL::pg_catalog.oid WHERE false";
  const unions = catalogs
    .map(
      (name) =>
        `SELECT ${literal(name)}::pg_catalog.text AS catalog,
      pg_catalog.count(*) FILTER (WHERE t.oid OPERATOR(pg_catalog.<) ${FIRST_NORMAL_OBJECT_ID}::pg_catalog.oid)::pg_catalog.int8 AS builtin,
      pg_catalog.count(*) FILTER (WHERE t.oid OPERATOR(pg_catalog.>=) ${FIRST_NORMAL_OBJECT_ID}::pg_catalog.oid
        AND NOT EXISTS (SELECT FROM ours o WHERE o.classid ${eq} t.tableoid AND o.objid ${eq} t.oid))::pg_catalog.int8 AS "user"
      FROM pg_catalog.${quote(name)} t`,
    )
    .join(" UNION ALL ");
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
  pg_catalog.jsonb_build_object(
    'pg_shdepend', (SELECT pg_catalog.count(*)::pg_catalog.int8 FROM pg_catalog.pg_shdepend s, db
      WHERE s.dbid ${eq} db.oid AND NOT EXISTS (SELECT FROM ours o WHERE o.classid ${eq} s.classid AND o.objid ${eq} s.objid)),
    'pg_db_role_setting', (SELECT pg_catalog.count(*)::pg_catalog.int8 FROM pg_catalog.pg_db_role_setting r, db WHERE r.setdatabase ${eq} db.oid),
    'pg_shdescription', (SELECT pg_catalog.count(*)::pg_catalog.int8 FROM pg_catalog.pg_shdescription d, db
      WHERE d.classoid ${eq} 'pg_catalog.pg_database'::pg_catalog.regclass AND d.objoid ${eq} db.oid),
    'pg_shseclabel', (SELECT pg_catalog.count(*)::pg_catalog.int8 FROM pg_catalog.pg_shseclabel l, db
      WHERE l.classoid ${eq} 'pg_catalog.pg_database'::pg_catalog.regclass AND l.objoid ${eq} db.oid)
  ) AS shared,
  pg_catalog.current_setting('server_version_num') AS "serverVersionNum",
  pg_catalog.current_database()::pg_catalog.text AS "databaseName",
  pg_catalog.current_setting('search_path') AS "searchPath",
  EXISTS (SELECT FROM pg_catalog.pg_locks l, db
    WHERE l.locktype ${eq} 'advisory'::pg_catalog.text AND l.database ${eq} db.oid
      AND l.classid ${eq} 40::pg_catalog.oid AND l.objid ${eq} 45::pg_catalog.oid AND l.objsubid ${eq} 2::pg_catalog.int2
      AND l.pid ${eq} pg_catalog.pg_backend_pid() AND l.mode ${eq} 'ExclusiveLock'::pg_catalog.text AND l.granted) AS "lockHeld",
  ${options.includeXid ? "pg_catalog.pg_current_xact_id()::pg_catalog.text" : "NULL::pg_catalog.text"} AS xid`;
}

export async function listLocalCatalogs(db: Client): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(CATALOG_LIST_SQL);
  if (!rows.length) throw new RehearsalError("No local system catalogs found.");
  return rows.map(({ name }) => name);
}

export async function readCatalogSnapshot(
  db: Client,
  catalogs: readonly string[],
  options: { roots?: BootstrapRoots; includeXid?: boolean } = {},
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
): Promise<CatalogSnapshot> {
  const db = connection(template.pgConfig, true);
  try {
    await db.connect();
    await db.query("SET search_path = pg_catalog");
    await db.query("BEGIN READ ONLY");
    try {
      await db.query("SET LOCAL row_security = off");
      return await readCatalogSnapshot(db, await listLocalCatalogs(db));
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

export function compareEmptyCatalog(
  target: CatalogSnapshot,
  template: CatalogSnapshot,
  endpoints: { target: string; template: string },
) {
  if (endpoints.target !== endpoints.template)
    throw new RehearsalError("Template is not a clean twin: endpoint differs.");
  if (template.searchPath !== "pg_catalog")
    throw new RehearsalError(
      "Template is not a clean twin: search path differs.",
    );
  if (template.publicOwner === null)
    throw new RehearsalError("Template is not a clean twin: pg_namespace.");
  for (const name of Object.keys(template.catalogs).sort())
    if (template.catalogs[name].user !== 0)
      throw new RehearsalError(`Template is not a clean twin: ${name}.`);
  if (template.databaseName === target.databaseName)
    throw new RehearsalError("Template is not a clean twin: same database.");
  if (template.serverVersionNum !== target.serverVersionNum)
    throw new RehearsalError(
      "Template is not a clean twin: server version differs.",
    );
  if (!target.lockHeld || target.searchPath !== "pg_catalog")
    throw new RehearsalError("Placement lock and catalog path required.");

  const names = [
    ...new Set([
      ...Object.keys(target.catalogs),
      ...Object.keys(template.catalogs),
    ]),
  ].sort();
  for (const name of names) {
    const current = target.catalogs[name];
    const reference = template.catalogs[name];
    if (!current || !reference || current.user !== 0)
      throw new RehearsalError(`Database is not empty: ${name}.`);
  }
  for (const name of names)
    if (target.catalogs[name].builtin !== template.catalogs[name].builtin)
      throw new RehearsalError(`Database is not empty: ${name}.`);
  if (
    target.publicOwner === null ||
    target.publicOwner !== template.publicOwner ||
    target.publicAcl !== template.publicAcl
  )
    throw new RehearsalError("Database is not empty: pg_namespace.");
  for (const name of SHARED_CATALOGS)
    if (target.shared[name] !== template.shared[name])
      throw new RehearsalError(`Database is not empty: ${name}.`);
}
