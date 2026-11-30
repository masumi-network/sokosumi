import { createHash } from "node:crypto";
import type { Client } from "pg";
import placement from "../../prisma/network-tables.json" with { type: "json" };

export const networkTables = new Set([
  ...Object.values(placement.network),
  ...placement.networkJoinTables,
]);
export const sharedObjects = new Set([
  ...Object.values(placement.shared),
  ...placement.sharedSqlOnly,
]);
export const networkEnums = new Set(placement.networkEnums);
export const networkFunctions = new Set(placement.networkFunctions);

export const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
export const qualified = (schema: string, name: string) =>
  `${quote(schema)}.${quote(name)}`;
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export class RehearsalError extends Error {}

export function sqlState(error: unknown) {
  const code =
    error && typeof error === "object" && "code" in error && error.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code)
    ? `operation failed [${code}]`
    : "operation failed";
}

export interface Reference {
  schema: string;
  table: string;
  columns: string[];
  sourceColumns: string[];
  match: string;
  onDelete: string;
  onUpdate: string;
  deleteColumns: number[] | null;
  validated: boolean;
}
interface Details {
  extension?: string;
  ownedBy?: { schema: string; table: string; column: string };
  reference?: Reference;
  labels?: string[];
  columnType?: string;
  signature?: string;
  declaration?: string;
  attribute?: number;
  notNull?: boolean;
  collation?: string;
  identity?: string;
  generated?: string;
  options?: string[];
  persistence?: string;
  accessMethod?: string;
  constraintKind?: string;
  constraintColumn?: string;
  backedByConstraint?: boolean;
  enabled?: string;
  sequenceDefinition?: string[];
}
export interface CatalogObject {
  kind: string;
  schema: string;
  table: string;
  name: string;
  definition: string | null;
  details: Details;
}

type CatalogIdentity = Pick<
  CatalogObject,
  "kind" | "schema" | "table" | "name"
>;

export const objectKey = (row: CatalogIdentity) =>
  JSON.stringify([row.kind, row.schema, row.table, row.name]);
export const objectName = (row: CatalogIdentity) =>
  `${row.schema}.${row.table ? `${row.table}.` : ""}${row.name}`;

const CATALOG = `
WITH relations AS (
  SELECT c.*, n.nspname AS schema, e.extname AS extension
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_class'::regclass
    AND d.objid = c.oid AND d.deptype = 'e'
  LEFT JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
  WHERE n.nspname = ANY($1)
)
SELECT * FROM (
  SELECT CASE r.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table'
      WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'f' THEN 'foreign table'
      ELSE 'sequence' END AS kind, r.schema, '' AS "table", r.relname::text AS name,
    CASE WHEN r.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(r.oid, true)
      WHEN r.relkind = 'p' THEN pg_catalog.pg_get_partkeydef(r.oid) END AS definition,
    jsonb_strip_nulls(jsonb_build_object(
      'extension', r.extension, 'options', r.reloptions,
      'persistence', r.relpersistence, 'accessMethod', am.amname,
      'ownedBy', (SELECT jsonb_build_object('schema', ns.nspname, 'table', t.relname, 'column', a.attname)
        FROM pg_catalog.pg_depend d
        JOIN pg_catalog.pg_class t ON t.oid = d.refobjid
        JOIN pg_catalog.pg_namespace ns ON ns.oid = t.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
        WHERE d.classid = 'pg_catalog.pg_class'::regclass AND d.objid = r.oid
          AND d.deptype IN ('a', 'i') AND r.relkind = 'S'),
      'sequenceDefinition', (SELECT ARRAY[s.seqtypid::regtype::text, s.seqstart::text,
        s.seqincrement::text, s.seqmin::text, s.seqmax::text, s.seqcache::text, s.seqcycle::text]
        FROM pg_catalog.pg_sequence s WHERE s.seqrelid = r.oid)
    )) AS details
  FROM relations r LEFT JOIN pg_catalog.pg_am am ON am.oid = r.relam
  WHERE r.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
  UNION ALL
  SELECT 'column', r.schema, r.relname, a.attname,
    pg_catalog.pg_get_expr(ad.adbin, a.attrelid, true),
    jsonb_strip_nulls(jsonb_build_object('columnType', pg_catalog.format_type(a.atttypid, a.atttypmod),
      'attribute', row_number() OVER (PARTITION BY r.oid ORDER BY a.attnum), 'notNull', a.attnotnull,
      'collation', CASE WHEN a.attcollation <> t.typcollation
        THEN pg_catalog.format('%I.%I', cn.nspname, coll.collname) END,
      'identity', NULLIF(a.attidentity, ''), 'generated', NULLIF(a.attgenerated, '')))
  FROM relations r JOIN pg_catalog.pg_attribute a ON a.attrelid = r.oid
  JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
  LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = r.oid AND ad.adnum = a.attnum
  LEFT JOIN pg_catalog.pg_collation coll ON coll.oid = a.attcollation
  LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid = coll.collnamespace
  WHERE r.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT CASE WHEN co.contype = 'f' THEN 'foreign key' ELSE 'constraint' END,
    r.schema, r.relname, co.conname, pg_catalog.pg_get_constraintdef(co.oid, true),
    jsonb_strip_nulls(jsonb_build_object('constraintKind', co.contype,
      'constraintColumn', CASE WHEN co.contype = 'n' THEN (
        SELECT a.attname FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = r.oid AND a.attnum = co.conkey[1]
      ) END,
      'reference', CASE WHEN co.contype = 'f' THEN jsonb_build_object(
        'schema', pns.nspname, 'table', p.relname, 'match', co.confmatchtype,
        'sourceColumns', ARRAY(SELECT a.attname FROM unnest(co.conkey) WITH ORDINALITY AS k(attnum, n)
          JOIN pg_catalog.pg_attribute a ON a.attrelid = r.oid AND a.attnum = k.attnum ORDER BY k.n),
        'columns', ARRAY(SELECT a.attname FROM unnest(co.confkey) WITH ORDINALITY AS k(attnum, n)
          JOIN pg_catalog.pg_attribute a ON a.attrelid = p.oid AND a.attnum = k.attnum ORDER BY k.n),
        'onDelete', (ARRAY['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL', 'SET DEFAULT'])[
          array_position(ARRAY['a', 'r', 'c', 'n', 'd'], co.confdeltype::text)],
        'onUpdate', (ARRAY['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL', 'SET DEFAULT'])[
          array_position(ARRAY['a', 'r', 'c', 'n', 'd'], co.confupdtype::text)],
        'deleteColumns', co.confdelsetcols, 'validated', co.convalidated) END))
  FROM relations r JOIN pg_catalog.pg_constraint co ON co.conrelid = r.oid
  LEFT JOIN pg_catalog.pg_class p ON p.oid = co.confrelid
  LEFT JOIN pg_catalog.pg_namespace pns ON pns.oid = p.relnamespace
  UNION ALL
  SELECT 'index', r.schema, r.relname, x.relname, pg_catalog.pg_get_indexdef(x.oid, 0, true),
    jsonb_build_object('backedByConstraint', EXISTS (
      SELECT FROM pg_catalog.pg_constraint co WHERE co.conindid = x.oid AND co.conrelid = r.oid
        AND co.contype IN ('p', 'u', 'x')), 'valid', i.indisvalid, 'ready', i.indisready)
  FROM relations r JOIN pg_catalog.pg_index i ON i.indrelid = r.oid
  JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid
  UNION ALL
  SELECT 'trigger', r.schema, r.relname, t.tgname, pg_catalog.pg_get_triggerdef(t.oid, true),
    jsonb_build_object('enabled', t.tgenabled)
  FROM relations r JOIN pg_catalog.pg_trigger t ON t.tgrelid = r.oid
  WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'enum', n.nspname, '', t.typname, NULL,
    jsonb_build_object('labels', ARRAY(SELECT e.enumlabel FROM pg_catalog.pg_enum e
      WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder))
  FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname = ANY($1) AND t.typtype = 'e'
  UNION ALL
  SELECT 'function', n.nspname, '', p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')',
    'CREATE OR REPLACE FUNCTION ' || substr(pg_catalog.pg_get_functiondef(p.oid),
      length('CREATE OR REPLACE FUNCTION ' || pg_catalog.quote_ident(n.nspname) || '.') + 1),
    jsonb_build_object('signature', p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')',
      'declaration', pg_catalog.quote_ident(p.proname))
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = ANY($1) AND p.prokind = 'f' AND NOT EXISTS (
    SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass
      AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'extension', n.nspname, '', e.extname, NULL, jsonb_build_object('version', e.extversion)
  FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
) objects
ORDER BY kind COLLATE "C", schema COLLATE "C", "table" COLLATE "C", name COLLATE "C"
`;

export async function readCatalog(
  db: Client,
  schemas: string[],
  path = schemas,
) {
  await db.query(`SET LOCAL search_path TO ${path.map(quote).join(", ")}`);
  return (await db.query<CatalogObject>(CATALOG, [schemas])).rows;
}

export function destination(row: Omit<CatalogObject, "definition">): string {
  if (row.schema !== "public") return row.schema;
  if (row.details.extension || row.name === "_prisma_migrations")
    return "public";
  if (row.table) return tableDestination(row.table);
  if (row.kind === "extension") return "public";
  if (row.kind === "enum")
    return networkEnums.has(row.name) ? "mainnet" : "shared";
  if (row.kind === "function")
    return networkFunctions.has(row.name) ? "mainnet" : "shared";
  if (row.details.ownedBy) return tableDestination(row.details.ownedBy.table);
  return tableDestination(row.name);
}

export function tableDestination(table: string) {
  if (networkTables.has(table)) return "mainnet";
  if (sharedObjects.has(table)) return "shared";
  return "public";
}

export function publicCatalog(rows: CatalogObject[]) {
  return rows.map(({ definition, ...row }) => ({
    ...row,
    definitionChecksum: definition === null ? null : digest(definition),
    crossesSchemas: row.details.reference
      ? row.schema !== row.details.reference.schema
      : undefined,
  }));
}

export async function userSchemas(db: Client) {
  const { rows } = await db.query<{ name: string }>(`
    SELECT nspname AS name FROM pg_catalog.pg_namespace
    WHERE nspname <> 'information_schema' AND nspname !~ '^pg_'
    ORDER BY nspname COLLATE "C"
  `);
  return rows.map(({ name }) => name);
}
