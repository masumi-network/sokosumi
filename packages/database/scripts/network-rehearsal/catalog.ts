import { createHash } from "node:crypto";
import type { Client } from "pg";
import placement from "../../prisma/network-tables.json" with { type: "json" };

import type {
  Prisma,
  PrismaClient,
} from "../../src/generated/prisma/client.js";

type PrismaView = {
  [M in Prisma.ModelName]: "create" extends keyof PrismaClient[Uncapitalize<M>]
    ? never
    : M;
}[Prisma.ModelName];

export const viewModels = [
  "TaskVisibleTopic",
] as const satisfies readonly PrismaView[];
type ListedView = (typeof viewModels)[number];
// Both directions matter: every listed model is a view, and every Prisma view is listed.
const viewNames = new Set<string>(
  viewModels.map(
    (model: PrismaView) => placement.shared[model satisfies ListedView],
  ),
);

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

export interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

export const linkTables = [
  "task_event_charge",
  "soko_bot_delegation_job",
] as const;

export const linkNetworkCheck = (network: string) =>
  `CHECK (network = '${network}'::text)`;

export function requiredKind(name: string): "table" | "view" | "sequence" {
  if (placement.sharedSqlOnly.includes(name)) return "sequence";
  if (viewNames.has(name)) return "view";
  if (networkTables.has(name) || sharedObjects.has(name)) return "table";
  throw new RehearsalError(`Unknown placement relation: ${name}.`);
}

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
  owner?: string;
  acl?: string;
  rowTypeAcl?: string;
  comment?: string;
  rowSecurity?: boolean;
  forceRowSecurity?: boolean;
  defaultSchemaPrivileges?: boolean;
  schemaScoped?: boolean;
}
const L_AE = "relation:AccessExclusiveLock" as const;
const P_NS = "object:AccessShareLock(pg_namespace)" as const;
const P_EXT = "object:AccessShareLock(pg_extension)" as const;
type LockName =
  | typeof L_AE
  | "object:ExclusiveLock(pg_type)"
  | "object:AccessExclusiveLock(pg_proc)";
export type KindRule =
  | readonly ["locked", LockName, "relation" | "enum" | "function", boolean?]
  | readonly ["refused"]
  | readonly [
      "class2",
      string,
      (typeof P_NS | typeof P_EXT)?,
      boolean?,
      boolean?,
    ];
const L_REL: KindRule = ["locked", L_AE, "relation"];
const L_PAR: KindRule = ["locked", L_AE, "relation", true];
const REFUSED: KindRule = ["refused"];

export const catalogKindHolders = {
  table: L_REL,
  "partitioned table": REFUSED,
  view: L_REL,
  "materialized view": REFUSED,
  "foreign table": REFUSED,
  sequence: L_REL,
  column: L_PAR,
  "foreign key": L_PAR,
  constraint: L_PAR,
  index: L_REL,
  trigger: L_PAR,
  policy: L_PAR,
  rule: L_PAR,
  enum: ["locked", "object:ExclusiveLock(pg_type)", "enum"],
  function: ["locked", "object:AccessExclusiveLock(pg_proc)", "function"],
  extension: ["class2", "extension metadata is class 2", P_EXT],
  schema: ["class2", "existing schema ACL/owner is class 2", P_NS, true, true],
  "schema comment": [
    "class2",
    "public schema comment is class 2",
    P_NS,
    true,
    true,
  ],
  "default privileges": ["class2", "future default privileges are class 2"],
  "role search paths": ["class2", "role search_path settings are class 2"],
} as const satisfies Record<string, KindRule>;

export type CatalogBaseKind = keyof typeof catalogKindHolders;
export type CatalogKind = CatalogBaseKind | `unsupported ${string}`;

export interface CatalogObject {
  kind: CatalogKind;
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
  [row.schema, row.table, row.name].filter(Boolean).join(".");

export const CATALOG_SQL = `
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
      'owner', md5(pg_catalog.pg_get_userbyid(r.relowner)), 'acl', md5(r.relacl::text),
      'rowTypeAcl', md5((SELECT t.typacl::text FROM pg_catalog.pg_type t WHERE t.oid = r.reltype)),
      'comment', md5(pg_catalog.obj_description(r.oid, 'pg_class')),
      'rowSecurity', r.relrowsecurity, 'forceRowSecurity', r.relforcerowsecurity,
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
      'acl', md5(a.attacl::text), 'comment', md5(pg_catalog.col_description(r.oid, a.attnum)),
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
      'comment', md5(pg_catalog.obj_description(co.oid, 'pg_constraint')),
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
    jsonb_strip_nulls(jsonb_build_object('comment', md5(pg_catalog.obj_description(x.oid, 'pg_class')),
      'backedByConstraint', EXISTS (
      SELECT FROM pg_catalog.pg_constraint co WHERE co.conindid = x.oid AND co.conrelid = r.oid
        AND co.contype IN ('p', 'u', 'x')), 'valid', i.indisvalid, 'ready', i.indisready))
  FROM relations r JOIN pg_catalog.pg_index i ON i.indrelid = r.oid
  JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid
  UNION ALL
  SELECT 'trigger', r.schema, r.relname, t.tgname, pg_catalog.pg_get_triggerdef(t.oid, true),
    jsonb_strip_nulls(jsonb_build_object('enabled', t.tgenabled,
      'comment', md5(pg_catalog.obj_description(t.oid, 'pg_trigger'))))
  FROM relations r JOIN pg_catalog.pg_trigger t ON t.tgrelid = r.oid
  WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'policy', r.schema, r.relname, p.polname,
    jsonb_build_array(p.polcmd, p.polpermissive, p.polroles,
      pg_catalog.pg_get_expr(p.polqual, r.oid, true),
      pg_catalog.pg_get_expr(p.polwithcheck, r.oid, true))::text,
    jsonb_strip_nulls(jsonb_build_object('comment', md5(pg_catalog.obj_description(p.oid, 'pg_policy'))))
  FROM relations r JOIN pg_catalog.pg_policy p ON p.polrelid = r.oid
  UNION ALL
  SELECT 'rule', r.schema, r.relname, w.rulename, pg_catalog.pg_get_ruledef(w.oid, true),
    jsonb_strip_nulls(jsonb_build_object('enabled', w.ev_enabled,
      'comment', md5(pg_catalog.obj_description(w.oid, 'pg_rewrite'))))
  FROM relations r JOIN pg_catalog.pg_rewrite w ON w.ev_class = r.oid
  WHERE w.rulename <> '_RETURN'
  UNION ALL
  SELECT 'enum', n.nspname, '', t.typname, NULL,
    jsonb_strip_nulls(jsonb_build_object('labels', ARRAY(SELECT e.enumlabel FROM pg_catalog.pg_enum e
      WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder),
      'owner', md5(pg_catalog.pg_get_userbyid(t.typowner)), 'acl', md5(t.typacl::text),
      'comment', md5(pg_catalog.obj_description(t.oid, 'pg_type'))))
  FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  WHERE n.nspname = ANY($1) AND t.typtype = 'e' AND NOT EXISTS (
    SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_type'::regclass
      AND d.objid = t.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'function', n.nspname, '', p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')',
    'CREATE OR REPLACE FUNCTION ' || substr(pg_catalog.pg_get_functiondef(p.oid),
      length('CREATE OR REPLACE FUNCTION ' || pg_catalog.quote_ident(n.nspname) || '.') + 1),
    jsonb_strip_nulls(jsonb_build_object('signature', p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')',
      'declaration', pg_catalog.quote_ident(p.proname),
      'owner', md5(pg_catalog.pg_get_userbyid(p.proowner)), 'acl', md5(p.proacl::text),
      'comment', md5(pg_catalog.obj_description(p.oid, 'pg_proc'))))
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = ANY($1) AND p.prokind = 'f' AND NOT EXISTS (
    SELECT FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::regclass
      AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'extension', n.nspname, '', e.extname, NULL,
    jsonb_strip_nulls(jsonb_build_object('version', e.extversion,
      'owner', md5(pg_catalog.pg_get_userbyid(e.extowner)),
      'comment', md5(pg_catalog.obj_description(e.oid, 'pg_extension'))))
  FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
  WHERE n.nspname = ANY($1)
  UNION ALL
  SELECT 'schema', n.nspname, '', '', NULL,
    jsonb_build_object('owner', md5(pg_catalog.pg_get_userbyid(n.nspowner)), 'acl', md5(n.nspacl::text),
      'defaultSchemaPrivileges', n.nspowner = 'pg_database_owner'::regrole
        AND n.nspacl::text = '{pg_database_owner=UC/pg_database_owner,=U/pg_database_owner}')
  FROM pg_catalog.pg_namespace n WHERE n.nspname = ANY($1)
  UNION ALL
  SELECT 'schema comment', n.nspname, '', '', pg_catalog.obj_description(n.oid, 'pg_namespace'), '{}'::jsonb
  FROM pg_catalog.pg_namespace n
  WHERE n.nspname = ANY($1) AND pg_catalog.obj_description(n.oid, 'pg_namespace') IS NOT NULL
  UNION ALL
  SELECT 'default privileges', coalesce(n.nspname, 'public'), '',
    CASE WHEN a.defaclnamespace = 0 THEN 'global' ELSE 'schema' END,
    jsonb_agg(jsonb_build_array(pg_catalog.pg_get_userbyid(a.defaclrole), a.defaclobjtype, a.defaclacl::text)
      ORDER BY a.defaclrole, a.defaclobjtype)::text,
    jsonb_build_object('schemaScoped', a.defaclnamespace <> 0)
  FROM pg_catalog.pg_default_acl a LEFT JOIN pg_catalog.pg_namespace n ON n.oid = a.defaclnamespace
  WHERE coalesce(n.nspname, 'public') = ANY($1)
  GROUP BY a.defaclnamespace, n.nspname
  UNION ALL
  SELECT 'role search paths', 'public', '', '',
    jsonb_agg(jsonb_build_array(s.setdatabase <> 0, s.setrole, setting)
      ORDER BY s.setdatabase, s.setrole, setting)::text, '{}'::jsonb
  FROM pg_catalog.pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) AS config(setting)
  WHERE 'public' = ANY($1) AND setting LIKE 'search_path=%'
    AND s.setdatabase IN (0, (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()))
  HAVING count(*) > 0
  UNION ALL
  SELECT 'unsupported ' || item.kind, n.nspname, '', item.name, NULL, '{}'::jsonb
  FROM (
    SELECT t.oid, t.typnamespace AS namespace, 'pg_catalog.pg_type'::regclass AS classid,
      CASE t.typtype WHEN 'd' THEN 'domain' WHEN 'c' THEN 'composite type'
        WHEN 'r' THEN 'range type' ELSE 'type' END AS kind, t.typname::text AS name
    FROM pg_catalog.pg_type t LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
    WHERE t.typtype <> 'e' AND (c.oid IS NULL OR c.relkind = 'c')
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_type base WHERE base.typarray = t.oid)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_range r WHERE r.rngmultitypid = t.oid)
    UNION ALL
    SELECT p.oid, p.pronamespace, 'pg_catalog.pg_proc'::regclass,
      CASE p.prokind WHEN 'p' THEN 'procedure' WHEN 'a' THEN 'aggregate' ELSE 'routine' END,
      p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')'
    FROM pg_catalog.pg_proc p WHERE p.prokind <> 'f'
    UNION ALL
    SELECT s.oid, s.stxnamespace, 'pg_catalog.pg_statistic_ext'::regclass, 'extended statistics', s.stxname
    FROM pg_catalog.pg_statistic_ext s
  ) item JOIN pg_catalog.pg_namespace n ON n.oid = item.namespace
  WHERE n.nspname = ANY($1) AND NOT EXISTS (
    SELECT FROM pg_catalog.pg_depend d WHERE d.classid = item.classid
      AND d.objid = item.oid AND d.deptype = 'e')
) objects
ORDER BY kind COLLATE "C", schema COLLATE "C", "table" COLLATE "C", name COLLATE "C"
`;

export async function readCatalog(
  db: Client,
  schemas: string[],
  path = schemas,
) {
  await db.query(`SET LOCAL search_path TO ${path.map(quote).join(", ")}`);
  return (await db.query<CatalogObject>(CATALOG_SQL, [schemas])).rows;
}

export async function readSplitCatalog(
  db: Client,
  schemas: readonly string[] = ["public", "shared", "mainnet", "preprod"],
) {
  const main = ["mainnet", "shared", "public"].filter((schema) =>
    schemas.includes(schema),
  );
  const preprod = schemas.filter((schema) => schema === "preprod");
  const preprodPath = ["preprod", "shared", "public"].filter((schema) =>
    schemas.includes(schema),
  );
  return [
    ...(main.length ? await readCatalog(db, main) : []),
    ...(preprod.length ? await readCatalog(db, preprod, preprodPath) : []),
  ].sort((a, b) => {
    const left = objectKey(a);
    const right = objectKey(b);
    return left < right ? -1 : Number(left !== right);
  });
}

export function destination(row: Omit<CatalogObject, "definition">): string {
  if (row.schema !== "public") return row.schema;
  if (row.details.extension || row.name === "_prisma_migrations")
    return "public";
  if (row.table) return tableDestination(row.table);
  if (
    [
      "extension",
      "schema",
      "schema comment",
      "default privileges",
      "role search paths",
    ].includes(row.kind)
  )
    return "public";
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

export type CatalogEntry = ReturnType<typeof publicCatalog>[number];

export function equivalent(expected: unknown, actual: unknown) {
  return JSON.stringify(expected) === JSON.stringify(actual);
}

export function compareInventory(
  before: CatalogEntry[],
  after: CatalogEntry[],
  reverse: boolean,
): Check[] {
  const found = new Map(after.map((row) => [objectKey(row), row]));
  const checks: Check[] = [];
  for (const row of before) {
    const schema = reverse ? row.schema : destination(row);
    const targetSchemas = reverse
      ? [schema]
      : row.kind === "schema"
        ? ["public", "shared", "mainnet", "preprod"]
        : schema === "mainnet"
          ? [schema, "preprod"]
          : [schema];
    for (const target of targetSchemas) {
      // Preprod's link CHECKs name Preprod: these are the clone
      // definitions that differ from Mainnet's.
      const ownLiteral =
        !reverse &&
        target === "preprod" &&
        row.kind === "constraint" &&
        linkTables.some(
          (table) =>
            row.table === table && row.name === `${table}_network_check`,
        );
      const ref = row.details.reference;
      const owner = row.details.ownedBy;
      const parentSchema = (name: string, original: string) =>
        !reverse && original === "public"
          ? target === "preprod" && networkTables.has(name)
            ? "preprod"
            : tableDestination(name)
          : original;
      const expected = {
        ...row,
        schema: target,
        details: {
          ...row.details,
          ...(owner && {
            ownedBy: {
              ...owner,
              schema: parentSchema(owner.table, owner.schema),
            },
          }),
          ...(ref && {
            reference: { ...ref, schema: parentSchema(ref.table, ref.schema) },
          }),
        },
        crossesSchemas: ref
          ? target !== parentSchema(ref.table, ref.schema)
          : undefined,
      };
      const key = objectKey(expected);
      const actual = found.get(key);
      found.delete(key);
      if (ownLiteral)
        expected.definitionChecksum = digest(linkNetworkCheck("preprod"));
      if (!equivalent(expected, actual)) {
        const difference = actual
          ? Object.keys(expected)
              .filter(
                (field) =>
                  !equivalent(
                    expected[field as keyof CatalogEntry],
                    actual[field as keyof CatalogEntry],
                  ),
              )
              .join(", ")
          : "missing";
        checks.push({
          name: `${row.kind} ${objectName(expected)}`,
          pass: false,
          detail: `${objectName(row)} → ${objectName(expected)}: ${difference}.`,
        });
      }
    }
  }
  for (const row of found.values()) {
    checks.push({
      name: `${row.kind} ${objectName(row)}`,
      pass: false,
      detail: "Unexpected catalog object.",
    });
  }
  return [
    {
      name: "Catalog definitions and placement",
      pass: !checks.length,
      detail: `${before.length} original objects, ${after.length} observed objects, ${checks.length} differences.`,
    },
    ...checks,
  ];
}

export async function userSchemas(db: Client) {
  const { rows } = await db.query<{ name: string }>(`
    SELECT nspname AS name FROM pg_catalog.pg_namespace
    WHERE nspname <> 'information_schema' AND nspname !~ '^pg_'
    ORDER BY nspname COLLATE "C"
  `);
  return rows.map(({ name }) => name);
}
