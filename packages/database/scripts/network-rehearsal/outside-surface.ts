import { createHash } from "node:crypto";
import type { Client } from "pg";
import {
  type CatalogObject,
  networkEnums,
  networkFunctions,
  networkTables,
  quote,
  RehearsalError,
  sharedObjects,
  sqlState,
} from "./catalog.js";

export const OUTSIDE_SURFACE_FORMAT = "pg17-outside-surface-v1" as const;

export const REQUIRED_PUBLIC_EXTENSIONS = [
  "pg_trgm",
  "unaccent",
  "vector",
] as const;

const REQUIRED_EXTENSION_SET = new Set<string>(REQUIRED_PUBLIC_EXTENSIONS);

const ROLE_SCHEMAS = ["shared", "mainnet", "preprod"] as const;
const APP_SCHEMAS = ["public", "shared", "mainnet", "preprod"] as const;

// Every local pg_catalog table bearing an oid column in PostgreSQL 17.
const SUPPORTED_PG17_OID_CATALOGS = [
  "pg_am",
  "pg_amop",
  "pg_amproc",
  "pg_attrdef",
  "pg_cast",
  "pg_class",
  "pg_collation",
  "pg_constraint",
  "pg_conversion",
  "pg_default_acl",
  "pg_enum",
  "pg_event_trigger",
  "pg_extension",
  "pg_foreign_data_wrapper",
  "pg_foreign_server",
  "pg_language",
  "pg_largeobject_metadata",
  "pg_namespace",
  "pg_opclass",
  "pg_operator",
  "pg_opfamily",
  "pg_policy",
  "pg_proc",
  "pg_publication",
  "pg_publication_namespace",
  "pg_publication_rel",
  "pg_rewrite",
  "pg_statistic_ext",
  "pg_transform",
  "pg_trigger",
  "pg_ts_config",
  "pg_ts_dict",
  "pg_ts_parser",
  "pg_ts_template",
  "pg_type",
  "pg_user_mapping",
] as const;

const SUPPORTED_OID_CATALOG_SET = new Set<string>(SUPPORTED_PG17_OID_CATALOGS);

export const OUTSIDE_SECTION_NAMES = [
  "namespaces",
  "extensions",
  "database_wide",
  "edges",
  "access",
] as const;

export type OutsideSectionName = (typeof OUTSIDE_SECTION_NAMES)[number];

export type OutsideSurfaceWitness = {
  format: typeof OUTSIDE_SURFACE_FORMAT;
  root: string;
};

export interface OutsideSectionSummary {
  section: OutsideSectionName;
  count: number;
  digest: string;
}

export type OutsideViolationSource = "boundary" | "hooks";

export interface OutsideGateViolation {
  source: OutsideViolationSource;
  schema: string;
  key: string;
  reason: string;
}

export interface DefaultAclItem {
  scope: "global" | "schema";
  schema: string;
  creator: string;
  objtype: string;
  empty: boolean;
  grantor: string | null;
  grantee: string | null;
  privilege: string | null;
  grantable: boolean | null;
}

export interface RequiredExtensionMember {
  kind: string;
  schema: string;
  identity: string;
  definition: string | null;
  ownerIsDbOwner: boolean;
  owner: string;
  acl: string[];
  comment: string | null;
  seclabels: string[];
}

export interface RequiredExtensionSummary {
  name: string;
  schema: string;
  version: string;
  relocatable: boolean;
  ownerIsDbOwner: boolean;
  owner: string;
  comment: string | null;
  seclabels: string[];
  config: string[];
  members: RequiredExtensionMember[];
}

export interface AdditionalPublicTrigger {
  schema: "public";
  table: string;
  trigger: string;
  outcomeKey: string;
}

export interface OutsideSurfaceProjection {
  additionalPublicExtensions: string[];
  additionalPublicRelations: string[];
  additionalPublicTriggers: AdditionalPublicTrigger[];
  defaultAclItems: DefaultAclItem[];
  requiredExtensions: Record<string, RequiredExtensionSummary>;
}

export interface OutsideSurfaceReadResult {
  witness: OutsideSurfaceWitness;
  sections: OutsideSectionSummary[];
  projection: OutsideSurfaceProjection;
  violations: OutsideGateViolation[];
}

export interface ReadOutsideSurfaceOptions {
  layout: "pre-move" | "split";
  mode?: "enforce" | "collect";
}

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | CanonicalValue[]
  | { [key: string]: CanonicalValue };

function cmp(a: string, b: string): number {
  return a < b ? -1 : Number(a !== b);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function encodeCanonical(value: CanonicalValue): string {
  if (value === null) return "N;";
  if (typeof value === "boolean") return value ? "B1;" : "B0;";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new RehearsalError("Non-integer value in canonical record.");
    }
    return `I${String(value)};`;
  }
  if (typeof value === "string") {
    return `S${String(Buffer.byteLength(value, "utf8"))}:${value};`;
  }
  if (Array.isArray(value)) {
    return `A${String(value.length)}:[${value.map(encodeCanonical).join("")}];`;
  }
  const keys = Object.keys(value).sort(cmp);
  return `O${String(keys.length)}:{${keys
    .map((key) => encodeCanonical(key) + encodeCanonical(value[key]))
    .join("")}};`;
}

function summarizeSection(
  section: OutsideSectionName,
  records: CanonicalValue[],
): OutsideSectionSummary {
  const encoded = records.map(encodeCanonical).sort(cmp);
  return {
    section,
    count: encoded.length,
    digest: sha256(
      encodeCanonical([
        OUTSIDE_SURFACE_FORMAT,
        section,
        encoded.length,
        encoded,
      ]),
    ),
  };
}

export function computeOutsideRoot(
  sections: readonly OutsideSectionSummary[],
): string {
  return sha256(
    encodeCanonical([
      OUTSIDE_SURFACE_FORMAT,
      sections.map((entry) => [entry.section, entry.count, entry.digest]),
    ]),
  );
}

export function isValidOutsideWitness(
  value: unknown,
): value is OutsideSurfaceWitness {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 2 &&
    Object.hasOwn(record, "format") &&
    Object.hasOwn(record, "root") &&
    record.format === OUTSIDE_SURFACE_FORMAT &&
    typeof record.root === "string" &&
    /^[0-9a-f]{64}$/.test(record.root)
  );
}

// Parses a PostgreSQL search_path string following SplitIdentifierString rules.
export function parseSearchPathEntries(rawPath: string): string[] {
  const entries: string[] = [];
  let i = 0;
  const n = rawPath.length;
  while (i < n) {
    while (i < n && /\s/.test(rawPath[i])) i++;
    if (i >= n) break;
    if (rawPath[i] === ",") {
      i++;
      continue;
    }
    let token = "";
    let sawQuote = false;
    while (i < n && rawPath[i] !== ",") {
      if (rawPath[i] === '"') {
        sawQuote = true;
        i++;
        while (i < n) {
          if (rawPath[i] === '"') {
            if (i + 1 < n && rawPath[i + 1] === '"') {
              token += '"';
              i += 2;
            } else {
              i++;
              break;
            }
          } else {
            token += rawPath[i++];
          }
        }
      } else {
        let chunk = "";
        while (i < n && rawPath[i] !== "," && rawPath[i] !== '"') {
          chunk += rawPath[i++];
        }
        token += chunk;
      }
    }
    const cleaned = sawQuote ? token : token.trim().toLowerCase();
    if (cleaned.length > 0) entries.push(cleaned);
    if (i < n && rawPath[i] === ",") i++;
  }
  return entries;
}

const LEGACY_APP_RELATIONS = [
  ...networkTables,
  ...sharedObjects,
  "_prisma_migrations",
  "sokosumi_network_placement",
].sort(cmp);

const LEGACY_APP_ENUMS = [...networkEnums].sort(cmp);
const LEGACY_APP_FUNCTIONS = [...networkFunctions].sort(cmp);

// Recursive CTE resolving any catalog subobject to its owning root object and classifying
// every addressable object into 'common' (PG17 built-ins, SCHEMA public, and the 3 required
// public extensions + their valid members), 'app' (role schemas and ordinary public objects),
// or 'outside' (extra schemas, extra extensions + members, and user database-wide objects).
const CLASSIFY_CTE = `
WITH RECURSIVE
  db AS MATERIALIZED (
    SELECT d.oid, d.datname, d.datdba
    FROM pg_catalog.pg_database d
    WHERE d.datname OPERATOR(pg_catalog.=) pg_catalog.current_database()
  ),
  req_ext AS MATERIALIZED (
    SELECT e.oid, e.extname::pg_catalog.text AS extname
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) e.extnamespace
    WHERE n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name
      AND e.extname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($1::pg_catalog.text[])
  ),
  ext_direct AS MATERIALIZED (
    SELECT d.classid, d.objid, e.oid AS extoid, e.extname::pg_catalog.text AS extname,
      EXISTS (SELECT FROM req_ext r WHERE r.oid OPERATOR(pg_catalog.=) e.oid) AS is_required
    FROM pg_catalog.pg_depend d
    JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
    WHERE d.refclassid OPERATOR(pg_catalog.=) 'pg_catalog.pg_extension'::pg_catalog.regclass
      AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
  ),
  owner_link(child_class, child_oid, parent_class, parent_oid) AS (
    SELECT 'pg_catalog.pg_rewrite'::pg_catalog.regclass::pg_catalog.oid, r.oid,
           'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, r.ev_class
    FROM pg_catalog.pg_rewrite r
    UNION ALL
    SELECT 'pg_catalog.pg_trigger'::pg_catalog.regclass::pg_catalog.oid, g.oid,
           'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, g.tgrelid
    FROM pg_catalog.pg_trigger g
    UNION ALL
    SELECT 'pg_catalog.pg_attrdef'::pg_catalog.regclass::pg_catalog.oid, a.oid,
           'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, a.adrelid
    FROM pg_catalog.pg_attrdef a
    UNION ALL
    SELECT 'pg_catalog.pg_policy'::pg_catalog.regclass::pg_catalog.oid, p.oid,
           'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, p.polrelid
    FROM pg_catalog.pg_policy p
    UNION ALL
    SELECT 'pg_catalog.pg_constraint'::pg_catalog.regclass::pg_catalog.oid, c.oid,
           CASE WHEN c.conrelid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
             THEN 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid
             ELSE 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid END,
           CASE WHEN c.conrelid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
             THEN c.conrelid ELSE c.contypid END
    FROM pg_catalog.pg_constraint c
    WHERE c.conrelid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
       OR c.contypid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
    UNION ALL
    SELECT 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, i.indexrelid,
           'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, i.indrelid
    FROM pg_catalog.pg_index i
    UNION ALL
    SELECT 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, c.reltoastrelid,
           'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, c.oid
    FROM pg_catalog.pg_class c
    WHERE c.reltoastrelid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
    UNION ALL
    SELECT 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, t.oid,
           'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, t.typrelid
    FROM pg_catalog.pg_type t
    JOIN pg_catalog.pg_class c ON c.oid OPERATOR(pg_catalog.=) t.typrelid
    WHERE t.typrelid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
      AND c.relkind OPERATOR(pg_catalog.<>) 'c'::pg_catalog."char"
    UNION ALL
    SELECT 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, elem.typarray,
           'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, elem.oid
    FROM pg_catalog.pg_type elem
    WHERE elem.typarray OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
    UNION ALL
    SELECT 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, r.rngmultitypid,
           'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, r.rngtypid
    FROM pg_catalog.pg_range r
    WHERE r.rngmultitypid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
    UNION ALL
    SELECT 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, d.objid,
           'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, d.refobjid
    FROM pg_catalog.pg_depend d
    JOIN pg_catalog.pg_class s ON s.oid OPERATOR(pg_catalog.=) d.objid
    WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
      AND d.refclassid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
      AND d.deptype OPERATOR(pg_catalog.=) ANY(ARRAY['a','i']::pg_catalog."char"[])
      AND s.relkind OPERATOR(pg_catalog.=) 'S'::pg_catalog."char"
  ),
  owner_walk(classid, objid, root_class, root_oid, depth) AS (
    SELECT l.child_class, l.child_oid, l.parent_class, l.parent_oid, 1
    FROM owner_link l
    UNION ALL
    SELECT w.classid, w.objid, l.parent_class, l.parent_oid, w.depth + 1
    FROM owner_walk w
    JOIN owner_link l ON l.child_class OPERATOR(pg_catalog.=) w.root_class
      AND l.child_oid OPERATOR(pg_catalog.=) w.root_oid
    WHERE w.depth < 8
  ),
  root_owner AS MATERIALIZED (
    SELECT DISTINCT ON (w.classid, w.objid)
      w.classid, w.objid, w.root_class, w.root_oid
    FROM owner_walk w
    ORDER BY w.classid, w.objid, w.depth DESC
  ),
  obj_ns AS MATERIALIZED (
    SELECT 'pg_catalog.pg_namespace'::pg_catalog.regclass::pg_catalog.oid AS classid, n.oid AS objid, n.nspname::pg_catalog.text AS schema
    FROM pg_catalog.pg_namespace n
    UNION ALL
    SELECT 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, c.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, t.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) t.typnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_proc'::pg_catalog.regclass::pg_catalog.oid, p.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) p.pronamespace
    UNION ALL
    SELECT 'pg_catalog.pg_operator'::pg_catalog.regclass::pg_catalog.oid, o.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_operator o JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) o.oprnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_opclass'::pg_catalog.regclass::pg_catalog.oid, oc.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_opclass oc JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) oc.opcnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_opfamily'::pg_catalog.regclass::pg_catalog.oid, ofa.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_opfamily ofa JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) ofa.opfnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_collation'::pg_catalog.regclass::pg_catalog.oid, co.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_collation co JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) co.collnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_conversion'::pg_catalog.regclass::pg_catalog.oid, cv.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_conversion cv JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) cv.connamespace
    UNION ALL
    SELECT 'pg_catalog.pg_statistic_ext'::pg_catalog.regclass::pg_catalog.oid, st.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_statistic_ext st JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) st.stxnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_ts_config'::pg_catalog.regclass::pg_catalog.oid, tc.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_ts_config tc JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) tc.cfgnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_ts_dict'::pg_catalog.regclass::pg_catalog.oid, td.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_ts_dict td JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) td.dictnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_ts_parser'::pg_catalog.regclass::pg_catalog.oid, tp.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_ts_parser tp JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) tp.prsnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_ts_template'::pg_catalog.regclass::pg_catalog.oid, tt.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_ts_template tt JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) tt.tmplnamespace
    UNION ALL
    SELECT 'pg_catalog.pg_default_acl'::pg_catalog.regclass::pg_catalog.oid, da.oid, n.nspname::pg_catalog.text
    FROM pg_catalog.pg_default_acl da
    JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) da.defaclnamespace
    WHERE da.defaclnamespace OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
  )
`;

function explodeAclSql(aclExpr: string): string {
  return `CASE
    WHEN ${aclExpr} IS NULL THEN NULL
    WHEN pg_catalog.cardinality(${aclExpr}) OPERATOR(pg_catalog.=) 0 THEN '[]'::pg_catalog.jsonb
    ELSE (
      SELECT pg_catalog.jsonb_agg(item ORDER BY item::pg_catalog.text COLLATE pg_catalog."C")
      FROM (
        SELECT pg_catalog.jsonb_build_array(
          pg_catalog.pg_get_userbyid(aclexp_.grantor),
          CASE WHEN aclexp_.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid
            THEN 'PUBLIC'
            ELSE 'role:' || pg_catalog.pg_get_userbyid(aclexp_.grantee)
          END,
          aclexp_.privilege_type,
          aclexp_.is_grantable
        ) AS item
        FROM pg_catalog.aclexplode(${aclExpr}) aclexp_
      ) exploded_
    )
  END`;
}

function seclabelsSql(
  classLiteral: string,
  oidExpr: string,
  subidExpr = "0",
): string {
  return `COALESCE((
    SELECT pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_array(seclbl_.provider, seclbl_.label)
      ORDER BY seclbl_.provider COLLATE pg_catalog."C", seclbl_.label COLLATE pg_catalog."C"
    )
    FROM pg_catalog.pg_seclabel seclbl_
    WHERE seclbl_.classoid OPERATOR(pg_catalog.=) '${classLiteral}'::pg_catalog.regclass
      AND seclbl_.objoid OPERATOR(pg_catalog.=) ${oidExpr}
      AND seclbl_.objsubid OPERATOR(pg_catalog.=) (${subidExpr})::pg_catalog.int4
  ), '[]'::pg_catalog.jsonb)`;
}

async function checkCatalogCompleteness(db: Client): Promise<void> {
  const { rows } = await db.query<{
    name: string;
    readable: boolean;
  }>(`
    SELECT c.relname::pg_catalog.text AS name,
      CASE
        WHEN c.relname OPERATOR(pg_catalog.=) 'pg_user_mapping'::pg_catalog.name
          THEN pg_catalog.has_table_privilege('pg_catalog.pg_user_mappings'::pg_catalog.regclass, 'SELECT'::pg_catalog.text)
        ELSE pg_catalog.has_any_column_privilege(c.oid, 'SELECT'::pg_catalog.text)
      END AS readable
    FROM pg_catalog.pg_class c
    WHERE c.relnamespace OPERATOR(pg_catalog.=) 'pg_catalog'::pg_catalog.regnamespace
      AND c.relkind OPERATOR(pg_catalog.=) 'r'::pg_catalog."char"
      AND NOT c.relisshared
      AND EXISTS (
        SELECT FROM pg_catalog.pg_attribute a
        WHERE a.attrelid OPERATOR(pg_catalog.=) c.oid
          AND a.attname OPERATOR(pg_catalog.=) 'oid'::pg_catalog.name
          AND a.atttypid OPERATOR(pg_catalog.=) 'pg_catalog.oid'::pg_catalog.regtype
          AND NOT a.attisdropped
      )
    ORDER BY c.relname COLLATE pg_catalog."C"
  `);
  if (!rows.length) {
    throw new RehearsalError("System catalogs incomplete.");
  }
  for (const row of rows) {
    if (!row.readable) {
      throw new RehearsalError(`Outside surface cannot read ${row.name}.`);
    }
    if (!SUPPORTED_OID_CATALOG_SET.has(row.name)) {
      const { rows: extra } = await db.query<{ count: string }>(
        `SELECT pg_catalog.count(*)::pg_catalog.text AS count
         FROM pg_catalog.${quote(row.name)}
         WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid`,
      );
      if (extra[0]?.count !== "0") {
        throw new RehearsalError(
          `Unsupported user object in catalog ${row.name}.`,
        );
      }
    }
  }
}

async function readHooksAndSubscriptions(db: Client): Promise<{
  records: CanonicalValue[];
  violations: OutsideGateViolation[];
}> {
  const records: CanonicalValue[] = [];
  const violations: OutsideGateViolation[] = [];

  const { rows: eventTriggers } = await db.query<{
    oid: string;
    name: string;
    event: string;
    owner: string;
    fn: string;
    enabled: string;
    tags: string[] | null;
    comment: string | null;
    seclabels: CanonicalValue[];
    extension: string | null;
  }>(`
    SELECT e.oid::pg_catalog.text AS oid,
      e.evtname::pg_catalog.text AS name,
      e.evtevent::pg_catalog.text AS event,
      pg_catalog.pg_get_userbyid(e.evtowner) AS owner,
      pg_catalog.format('%I.%I(%s)', fn_ns.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)) AS fn,
      e.evtenabled::pg_catalog.text AS enabled,
      e.evttags AS tags,
      pg_catalog.obj_description(e.oid, 'pg_event_trigger') AS comment,
      ${seclabelsSql("pg_catalog.pg_event_trigger", "e.oid")} AS seclabels,
      (SELECT ext.extname::pg_catalog.text
       FROM pg_catalog.pg_depend d
       JOIN pg_catalog.pg_extension ext ON ext.oid OPERATOR(pg_catalog.=) d.refobjid
       WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_event_trigger'::pg_catalog.regclass
         AND d.objid OPERATOR(pg_catalog.=) e.oid
         AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
       ORDER BY ext.extname COLLATE pg_catalog."C" LIMIT 1) AS extension
    FROM pg_catalog.pg_event_trigger e
    JOIN pg_catalog.pg_proc p ON p.oid OPERATOR(pg_catalog.=) e.evtfoid
    JOIN pg_catalog.pg_namespace fn_ns ON fn_ns.oid OPERATOR(pg_catalog.=) p.pronamespace
    ORDER BY e.evtname COLLATE pg_catalog."C", e.oid
  `);

  for (const evt of eventTriggers) {
    records.push([
      "event_trigger",
      evt.oid,
      evt.name,
      evt.event,
      evt.owner,
      evt.fn,
      evt.enabled,
      evt.tags,
      evt.comment,
      evt.seclabels,
      evt.extension,
    ]);
    if (evt.enabled !== "D") {
      violations.push({
        source: "hooks",
        schema: "public",
        key: `event_trigger:${evt.name}`,
        reason: `Check event triggers: Enabled event trigger ${quote(evt.name)}.`,
      });
    }
  }

  const {
    rows: [subAccess],
  } = await db.query<{ readable: boolean; canReadConninfo: boolean }>(`
    SELECT
      pg_catalog.has_column_privilege('pg_catalog.pg_subscription'::pg_catalog.regclass, 'subenabled', 'SELECT') AS readable,
      pg_catalog.has_column_privilege('pg_catalog.pg_subscription'::pg_catalog.regclass, 'subconninfo', 'SELECT') AS "canReadConninfo"
  `);
  if (!subAccess?.readable) {
    throw new RehearsalError("Outside surface cannot read pg_subscription.");
  }

  const conninfoExpr = subAccess.canReadConninfo
    ? "pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(COALESCE(s.subconninfo, ''), 'UTF8')), 'hex')"
    : "'unreadable'::pg_catalog.text";

  const { rows: subscriptions } = await db.query<{
    oid: string;
    name: string;
    owner: string;
    enabled: boolean;
    binary: boolean;
    stream: string;
    twophasestate: string;
    disableonerr: boolean;
    passwordrequired: boolean;
    runasowner: boolean;
    slotname: string | null;
    synccommit: string;
    publications: string[];
    origin: string | null;
    conninfoHash: string | null;
    comment: string | null;
    seclabels: CanonicalValue[];
  }>(`
    SELECT s.oid::pg_catalog.text AS oid,
      s.subname::pg_catalog.text AS name,
      pg_catalog.pg_get_userbyid(s.subowner) AS owner,
      s.subenabled AS enabled,
      s.subbinary AS binary,
      s.substream::pg_catalog.text AS stream,
      s.subtwophasestate::pg_catalog.text AS twophasestate,
      s.subdisableonerr AS disableonerr,
      s.subpasswordrequired AS passwordrequired,
      s.subrunasowner AS runasowner,
      s.subslotname::pg_catalog.text AS slotname,
      s.subsynccommit AS synccommit,
      s.subpublications AS publications,
      s.suborigin AS origin,
      ${conninfoExpr} AS "conninfoHash",
      pg_catalog.shobj_description(s.oid, 'pg_subscription') AS comment,
      COALESCE((
        SELECT pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_array(l.provider, l.label)
          ORDER BY l.provider COLLATE pg_catalog."C", l.label COLLATE pg_catalog."C"
        )
        FROM pg_catalog.pg_shseclabel l
        WHERE l.classoid OPERATOR(pg_catalog.=) 'pg_catalog.pg_subscription'::pg_catalog.regclass
          AND l.objoid OPERATOR(pg_catalog.=) s.oid
      ), '[]'::pg_catalog.jsonb) AS seclabels
    FROM pg_catalog.pg_subscription s
    JOIN pg_catalog.pg_database d ON d.oid OPERATOR(pg_catalog.=) s.subdbid
    WHERE d.datname OPERATOR(pg_catalog.=) pg_catalog.current_database()
    ORDER BY s.subname COLLATE pg_catalog."C", s.oid
  `);

  for (const sub of subscriptions) {
    records.push([
      "subscription",
      sub.oid,
      sub.name,
      sub.owner,
      sub.enabled,
      sub.binary,
      sub.stream,
      sub.twophasestate,
      sub.disableonerr,
      sub.passwordrequired,
      sub.runasowner,
      sub.slotname,
      sub.synccommit,
      sub.publications,
      sub.origin,
      sub.conninfoHash,
      sub.comment,
      sub.seclabels,
    ]);
    if (sub.enabled) {
      violations.push({
        source: "hooks",
        schema: "public",
        key: `subscription:${sub.name}`,
        reason: `Enabled subscription ${quote(sub.name)}.`,
      });
    }
  }

  return { records, violations };
}

async function readNamespacesSection(db: Client): Promise<CanonicalValue[]> {
  // Captures every nonsystem namespace outside ('public', 'shared', 'mainnet', 'preprod')
  // and all objects inside those namespaces, plus user-created non-extension objects
  // (oid >= 16384) placed inside pg_catalog or information_schema.
  const { rows } = await db.query<{ item: CanonicalValue }>(
    `
    WITH target_ns AS MATERIALIZED (
      SELECT n.oid, n.nspname::pg_catalog.text AS nspname,
        n.nspname OPERATOR(pg_catalog.=) ANY(ARRAY['pg_catalog','information_schema']::pg_catalog.name[]) AS is_system
      FROM pg_catalog.pg_namespace n
      WHERE n.nspname::pg_catalog.text OPERATOR(pg_catalog.<>) ALL($1::pg_catalog.text[])
        AND n.nspname OPERATOR(pg_catalog.<>) 'pg_toast'::pg_catalog.name
        AND n.nspname::pg_catalog.text OPERATOR(pg_catalog.!~) '^pg_(temp|toast_temp)_'
    ),
    ext_map AS MATERIALIZED (
      SELECT d.classid, d.objid, e.extname::pg_catalog.text AS extname
      FROM pg_catalog.pg_depend d
      JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
      WHERE d.refclassid OPERATOR(pg_catalog.=) 'pg_catalog.pg_extension'::pg_catalog.regclass
        AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
    ),
    rels AS MATERIALIZED (
      SELECT c.*, tn.nspname AS schema, tn.is_system,
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) c.oid LIMIT 1) AS extname
      FROM pg_catalog.pg_class c
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) c.relnamespace
      WHERE c.relkind OPERATOR(pg_catalog.<>) 't'::pg_catalog."char"
        AND c.relpersistence OPERATOR(pg_catalog.<>) 't'::pg_catalog."char"
        AND (NOT tn.is_system OR (
          c.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          AND NOT EXISTS (
            SELECT FROM ext_map em
            WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
              AND em.objid OPERATOR(pg_catalog.=) c.oid
          )
        ))
    )
    SELECT item FROM (
      SELECT pg_catalog.jsonb_build_array(
        'namespace', n.oid::pg_catalog.text, n.nspname::pg_catalog.text,
        pg_catalog.pg_get_userbyid(n.nspowner),
        ${explodeAclSql("n.nspacl")},
        pg_catalog.obj_description(n.oid, 'pg_namespace'),
        ${seclabelsSql("pg_catalog.pg_namespace", "n.oid")},
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_namespace'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) n.oid LIMIT 1)
      ) AS item
      FROM pg_catalog.pg_namespace n
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) n.oid
      WHERE NOT tn.is_system

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'relation', r.oid::pg_catalog.text, r.schema, r.relname::pg_catalog.text,
        r.relkind::pg_catalog.text, r.relpersistence::pg_catalog.text,
        am.amname::pg_catalog.text, r.reloptions,
        r.relrowsecurity, r.relforcerowsecurity, r.relispartition, r.relreplident::pg_catalog.text,
        pg_catalog.pg_get_expr(r.relpartbound, r.oid, true),
        CASE WHEN r.relkind OPERATOR(pg_catalog.=) ANY(ARRAY['v','m']::pg_catalog."char"[])
          THEN pg_catalog.pg_get_viewdef(r.oid, true)
          WHEN r.relkind OPERATOR(pg_catalog.=) 'p'::pg_catalog."char"
          THEN pg_catalog.pg_get_partkeydef(r.oid)
          WHEN r.relkind OPERATOR(pg_catalog.=) ANY(ARRAY['i','I']::pg_catalog."char"[])
          THEN pg_catalog.pg_get_indexdef(r.oid, 0, true)
          ELSE NULL
        END,
        (SELECT pg_catalog.jsonb_build_array(
          s.seqtypid::pg_catalog.regtype::pg_catalog.text, s.seqstart::pg_catalog.text,
          s.seqincrement::pg_catalog.text, s.seqmin::pg_catalog.text,
          s.seqmax::pg_catalog.text, s.seqcache::pg_catalog.text, s.seqcycle
        ) FROM pg_catalog.pg_sequence s WHERE s.seqrelid OPERATOR(pg_catalog.=) r.oid),
        (SELECT pg_catalog.jsonb_build_array(
          i.indisunique, i.indnullsnotdistinct, i.indisprimary, i.indisexclusion,
          i.indimmediate, i.indisclustered, i.indisvalid, i.indisready, i.indislive
        ) FROM pg_catalog.pg_index i WHERE i.indexrelid OPERATOR(pg_catalog.=) r.oid),
        (SELECT pg_catalog.jsonb_build_array(
          fs.srvname::pg_catalog.text,
          pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(COALESCE(ft.ftoptions::pg_catalog.text, ''), 'UTF8')), 'hex')
        ) FROM pg_catalog.pg_foreign_table ft
        JOIN pg_catalog.pg_foreign_server fs ON fs.oid OPERATOR(pg_catalog.=) ft.ftserver
        WHERE ft.ftrelid OPERATOR(pg_catalog.=) r.oid),
        pg_catalog.pg_get_userbyid(r.relowner),
        ${explodeAclSql("r.relacl")},
        (SELECT ${explodeAclSql("rt.typacl")} FROM pg_catalog.pg_type rt WHERE rt.oid OPERATOR(pg_catalog.=) r.reltype),
        pg_catalog.obj_description(r.oid, 'pg_class'),
        ${seclabelsSql("pg_catalog.pg_class", "r.oid")},
        r.extname
      )
      FROM rels r
      LEFT JOIN pg_catalog.pg_am am ON am.oid OPERATOR(pg_catalog.=) r.relam

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'column', r.oid::pg_catalog.text, r.schema, r.relname::pg_catalog.text,
        a.attnum::pg_catalog.int4,
        (pg_catalog.row_number() OVER (PARTITION BY r.oid ORDER BY a.attnum))::pg_catalog.int4,
        a.attname::pg_catalog.text,
        pg_catalog.format_type(a.atttypid, a.atttypmod),
        a.attnotnull, a.attstorage::pg_catalog.text, a.attcompression::pg_catalog.text,
        a.attidentity::pg_catalog.text, a.attgenerated::pg_catalog.text,
        CASE WHEN a.attcollation OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
          THEN pg_catalog.format('%I.%I', cn.nspname, coll.collname) ELSE NULL END,
        pg_catalog.pg_get_expr(ad.adbin, a.attrelid, true),
        a.attoptions,
        CASE WHEN a.attfdwoptions IS NOT NULL
          THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(a.attfdwoptions::pg_catalog.text, 'UTF8')), 'hex')
          ELSE NULL END,
        ${explodeAclSql("a.attacl")},
        pg_catalog.col_description(r.oid, a.attnum),
        ${seclabelsSql("pg_catalog.pg_class", "r.oid", "a.attnum")}
      )
      FROM rels r
      JOIN pg_catalog.pg_attribute a ON a.attrelid OPERATOR(pg_catalog.=) r.oid
      LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid OPERATOR(pg_catalog.=) r.oid AND ad.adnum OPERATOR(pg_catalog.=) a.attnum
      LEFT JOIN pg_catalog.pg_collation coll ON coll.oid OPERATOR(pg_catalog.=) a.attcollation
      LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid OPERATOR(pg_catalog.=) coll.collnamespace
      WHERE r.relkind OPERATOR(pg_catalog.=) ANY(ARRAY['r','p','v','m','f','c']::pg_catalog."char"[])
        AND a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'constraint', co.oid::pg_catalog.text, r.schema, r.relname::pg_catalog.text,
        co.conname::pg_catalog.text, co.contype::pg_catalog.text,
        co.condeferrable, co.condeferred, co.convalidated, co.connoinherit,
        pg_catalog.pg_get_constraintdef(co.oid, true),
        pg_catalog.obj_description(co.oid, 'pg_constraint')
      )
      FROM rels r
      JOIN pg_catalog.pg_constraint co ON co.conrelid OPERATOR(pg_catalog.=) r.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'trigger', g.oid::pg_catalog.text, r.schema, r.relname::pg_catalog.text,
        g.tgname::pg_catalog.text, g.tgenabled::pg_catalog.text,
        pg_catalog.pg_get_triggerdef(g.oid, true),
        pg_catalog.obj_description(g.oid, 'pg_trigger'),
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_trigger'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) g.oid LIMIT 1)
      )
      FROM rels r
      JOIN pg_catalog.pg_trigger g ON g.tgrelid OPERATOR(pg_catalog.=) r.oid
      WHERE NOT g.tgisinternal

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'policy', p.oid::pg_catalog.text, r.schema, r.relname::pg_catalog.text,
        p.polname::pg_catalog.text, p.polcmd::pg_catalog.text, p.polpermissive,
        ARRAY(
          SELECT role_label FROM (
            SELECT CASE WHEN roid OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'PUBLIC'
              ELSE 'role:' || pg_catalog.pg_get_userbyid(roid) END AS role_label
            FROM pg_catalog.unnest(p.polroles) roid
          ) rlabels
          ORDER BY role_label COLLATE pg_catalog."C"
        ),
        pg_catalog.pg_get_expr(p.polqual, r.oid, true),
        pg_catalog.pg_get_expr(p.polwithcheck, r.oid, true),
        pg_catalog.obj_description(p.oid, 'pg_policy')
      )
      FROM rels r
      JOIN pg_catalog.pg_policy p ON p.polrelid OPERATOR(pg_catalog.=) r.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'rule', w.oid::pg_catalog.text, r.schema, r.relname::pg_catalog.text,
        w.rulename::pg_catalog.text, w.ev_type::pg_catalog.text,
        w.ev_enabled::pg_catalog.text, w.is_instead,
        pg_catalog.pg_get_ruledef(w.oid, true),
        pg_catalog.obj_description(w.oid, 'pg_rewrite')
      )
      FROM rels r
      JOIN pg_catalog.pg_rewrite w ON w.ev_class OPERATOR(pg_catalog.=) r.oid
      WHERE w.rulename OPERATOR(pg_catalog.<>) '_RETURN'::pg_catalog.name

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'type', t.oid::pg_catalog.text, tn.nspname::pg_catalog.text, t.typname::pg_catalog.text,
        t.typtype::pg_catalog.text, t.typisdefined, t.typnotnull,
        CASE WHEN t.typbasetype OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
          THEN pg_catalog.format_type(t.typbasetype, t.typtypmod) ELSE NULL END,
        pg_catalog.pg_get_expr(t.typdefaultbin, 0),
        t.typdefault,
        ARRAY(
          SELECT e.enumlabel::pg_catalog.text
          FROM pg_catalog.pg_enum e
          WHERE e.enumtypid OPERATOR(pg_catalog.=) t.oid
          ORDER BY e.enumsortorder
        ),
        ARRAY(
          SELECT pg_catalog.format('%s:%s', dc.conname, pg_catalog.pg_get_constraintdef(dc.oid, true))
          FROM pg_catalog.pg_constraint dc
          WHERE dc.contypid OPERATOR(pg_catalog.=) t.oid
          ORDER BY dc.conname COLLATE pg_catalog."C"
        ),
        (SELECT pg_catalog.jsonb_build_array(
          pg_catalog.format_type(rg.rngsubtype, -1),
          rg.rngcollation::pg_catalog.oid::pg_catalog.text,
          rg.rngsubopc::pg_catalog.oid::pg_catalog.text,
          rg.rngcanonical::pg_catalog.regprocedure::pg_catalog.text,
          rg.rngsubdiff::pg_catalog.regprocedure::pg_catalog.text
        ) FROM pg_catalog.pg_range rg WHERE rg.rngtypid OPERATOR(pg_catalog.=) t.oid),
        pg_catalog.pg_get_userbyid(t.typowner),
        ${explodeAclSql("t.typacl")},
        pg_catalog.obj_description(t.oid, 'pg_type'),
        ${seclabelsSql("pg_catalog.pg_type", "t.oid")},
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) t.oid LIMIT 1)
      )
      FROM pg_catalog.pg_type t
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) t.typnamespace
      LEFT JOIN pg_catalog.pg_class tc ON tc.oid OPERATOR(pg_catalog.=) t.typrelid
      WHERE (tc.oid IS NULL OR tc.relkind OPERATOR(pg_catalog.=) 'c'::pg_catalog."char")
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_type elem WHERE elem.typarray OPERATOR(pg_catalog.=) t.oid)
        AND (NOT tn.is_system OR (
          t.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          AND NOT EXISTS (
            SELECT FROM ext_map em
            WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass
              AND em.objid OPERATOR(pg_catalog.=) t.oid
          )
        ))

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'routine', p.oid::pg_catalog.text, tn.nspname::pg_catalog.text, p.proname::pg_catalog.text,
        pg_catalog.pg_get_function_identity_arguments(p.oid),
        pg_catalog.pg_get_function_arguments(p.oid),
        CASE WHEN p.prokind OPERATOR(pg_catalog.=) 'p'::pg_catalog."char" THEN NULL
          ELSE pg_catalog.pg_get_function_result(p.oid) END,
        p.prokind::pg_catalog.text, l.lanname::pg_catalog.text,
        p.prosecdef, p.proleakproof, p.proisstrict, p.proretset,
        p.provolatile::pg_catalog.text, p.proparallel::pg_catalog.text,
        p.procost::pg_catalog.text, p.prorows::pg_catalog.text,
        p.prosupport::pg_catalog.regprocedure::pg_catalog.text,
        p.proconfig, p.prosrc, p.probin,
        CASE WHEN p.prokind OPERATOR(pg_catalog.=) ANY(ARRAY['f','p']::pg_catalog."char"[])
          THEN pg_catalog.pg_get_functiondef(p.oid)
          WHEN p.prokind OPERATOR(pg_catalog.=) 'a'::pg_catalog."char"
          THEN (
            SELECT pg_catalog.jsonb_build_array(
              ag.aggkind::pg_catalog.text, ag.aggnumdirectargs,
              ag.aggtransfn::pg_catalog.regprocedure::pg_catalog.text,
              ag.aggfinalfn::pg_catalog.regprocedure::pg_catalog.text,
              ag.aggcombinefn::pg_catalog.regprocedure::pg_catalog.text,
              ag.aggserialfn::pg_catalog.regprocedure::pg_catalog.text,
              ag.aggdeserialfn::pg_catalog.regprocedure::pg_catalog.text,
              ag.aggmtransfn::pg_catalog.regprocedure::pg_catalog.text,
              ag.aggminvtransfn::pg_catalog.regprocedure::pg_catalog.text,
              ag.aggmfinalfn::pg_catalog.regprocedure::pg_catalog.text,
              ag.aggfinalextra, ag.aggmfinalextra,
              ag.aggfinalmodify::pg_catalog.text, ag.aggmfinalmodify::pg_catalog.text,
              ag.aggsortop::pg_catalog.regoperator::pg_catalog.text,
              pg_catalog.format_type(ag.aggtranstype, -1), ag.aggtransspace,
              pg_catalog.format_type(ag.aggmtranstype, -1), ag.aggmtransspace,
              ag.agginitval, ag.aggminitval
            )::pg_catalog.text
            FROM pg_catalog.pg_aggregate ag WHERE ag.aggfnoid OPERATOR(pg_catalog.=) p.oid
          )
          ELSE NULL
        END,
        pg_catalog.pg_get_userbyid(p.proowner),
        ${explodeAclSql("p.proacl")},
        pg_catalog.obj_description(p.oid, 'pg_proc'),
        ${seclabelsSql("pg_catalog.pg_proc", "p.oid")},
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) p.oid LIMIT 1)
      )
      FROM pg_catalog.pg_proc p
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) p.pronamespace
      JOIN pg_catalog.pg_language l ON l.oid OPERATOR(pg_catalog.=) p.prolang
      WHERE NOT tn.is_system OR (
        p.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
        AND NOT EXISTS (
          SELECT FROM ext_map em
          WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
            AND em.objid OPERATOR(pg_catalog.=) p.oid
        )
      )

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'collation', co.oid::pg_catalog.text, tn.nspname::pg_catalog.text, co.collname::pg_catalog.text,
        co.collprovider::pg_catalog.text, co.collisdeterministic, co.collencoding,
        co.collcollate, co.collctype, co.colllocale, co.collicurules, co.collversion,
        pg_catalog.pg_get_userbyid(co.collowner),
        pg_catalog.obj_description(co.oid, 'pg_collation'),
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_collation'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) co.oid LIMIT 1)
      )
      FROM pg_catalog.pg_collation co
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) co.collnamespace
      WHERE NOT tn.is_system OR co.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'conversion', cv.oid::pg_catalog.text, tn.nspname::pg_catalog.text, cv.conname::pg_catalog.text,
        pg_catalog.pg_encoding_to_char(cv.conforencoding),
        pg_catalog.pg_encoding_to_char(cv.contoencoding),
        cv.conproc::pg_catalog.regprocedure::pg_catalog.text, cv.condefault,
        pg_catalog.pg_get_userbyid(cv.conowner),
        pg_catalog.obj_description(cv.oid, 'pg_conversion'),
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_conversion'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) cv.oid LIMIT 1)
      )
      FROM pg_catalog.pg_conversion cv
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) cv.connamespace
      WHERE NOT tn.is_system OR cv.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'opfamily', ofa.oid::pg_catalog.text, tn.nspname::pg_catalog.text, ofa.opfname::pg_catalog.text,
        am.amname::pg_catalog.text,
        pg_catalog.pg_get_userbyid(ofa.opfowner),
        pg_catalog.obj_description(ofa.oid, 'pg_opfamily'),
        ARRAY(
          SELECT op_entry FROM (
            SELECT pg_catalog.format('%s:%s:%s:%s:%s',
              ao.amopstrategy, ao.amoppurpose,
              pg_catalog.format_type(ao.amoplefttype, -1),
              pg_catalog.format_type(ao.amoprighttype, -1),
              ao.amopopr::pg_catalog.regoperator::pg_catalog.text) AS op_entry
            FROM pg_catalog.pg_amop ao
            WHERE ao.amopfamily OPERATOR(pg_catalog.=) ofa.oid
          ) ops
          ORDER BY op_entry COLLATE pg_catalog."C"
        ),
        ARRAY(
          SELECT proc_entry FROM (
            SELECT pg_catalog.format('%s:%s:%s:%s',
              ap.amprocnum,
              pg_catalog.format_type(ap.amproclefttype, -1),
              pg_catalog.format_type(ap.amprocrighttype, -1),
              ap.amproc::pg_catalog.regprocedure::pg_catalog.text) AS proc_entry
            FROM pg_catalog.pg_amproc ap
            WHERE ap.amprocfamily OPERATOR(pg_catalog.=) ofa.oid
          ) procs
          ORDER BY proc_entry COLLATE pg_catalog."C"
        )
      )
      FROM pg_catalog.pg_opfamily ofa
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) ofa.opfnamespace
      JOIN pg_catalog.pg_am am ON am.oid OPERATOR(pg_catalog.=) ofa.opfmethod
      WHERE NOT tn.is_system OR ofa.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'opclass', oc.oid::pg_catalog.text, tn.nspname::pg_catalog.text, oc.opcname::pg_catalog.text,
        am.amname::pg_catalog.text,
        pg_catalog.format_type(oc.opcintype, -1),
        oc.opcdefault,
        CASE WHEN oc.opckeytype OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
          THEN pg_catalog.format_type(oc.opckeytype, -1) ELSE NULL END,
        pg_catalog.pg_get_userbyid(oc.opcowner),
        pg_catalog.obj_description(oc.oid, 'pg_opclass')
      )
      FROM pg_catalog.pg_opclass oc
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) oc.opcnamespace
      JOIN pg_catalog.pg_am am ON am.oid OPERATOR(pg_catalog.=) oc.opcmethod
      WHERE NOT tn.is_system OR oc.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'statistics', st.oid::pg_catalog.text, tn.nspname::pg_catalog.text, st.stxname::pg_catalog.text,
        st.stxstattarget, st.stxkind,
        pg_catalog.pg_get_statisticsobjdef(st.oid),
        pg_catalog.pg_get_userbyid(st.stxowner),
        pg_catalog.obj_description(st.oid, 'pg_statistic_ext')
      )
      FROM pg_catalog.pg_statistic_ext st
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) st.stxnamespace
      WHERE NOT tn.is_system OR st.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'ts_config', tc.oid::pg_catalog.text, tn.nspname::pg_catalog.text, tc.cfgname::pg_catalog.text,
        pg_catalog.format('%I.%I', pn.nspname, tp.prsname),
        ARRAY(
          SELECT pg_catalog.format('%s:%s:%I.%I', m.maptokentype, m.mapseqno, dn.nspname, td.dictname)
          FROM pg_catalog.pg_ts_config_map m
          JOIN pg_catalog.pg_ts_dict td ON td.oid OPERATOR(pg_catalog.=) m.mapdict
          JOIN pg_catalog.pg_namespace dn ON dn.oid OPERATOR(pg_catalog.=) td.dictnamespace
          WHERE m.mapcfg OPERATOR(pg_catalog.=) tc.oid
          ORDER BY m.maptokentype, m.mapseqno
        ),
        pg_catalog.pg_get_userbyid(tc.cfgowner),
        pg_catalog.obj_description(tc.oid, 'pg_ts_config')
      )
      FROM pg_catalog.pg_ts_config tc
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) tc.cfgnamespace
      JOIN pg_catalog.pg_ts_parser tp ON tp.oid OPERATOR(pg_catalog.=) tc.cfgparser
      JOIN pg_catalog.pg_namespace pn ON pn.oid OPERATOR(pg_catalog.=) tp.prsnamespace
      WHERE NOT tn.is_system OR tc.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'ts_dict', td.oid::pg_catalog.text, tn.nspname::pg_catalog.text, td.dictname::pg_catalog.text,
        pg_catalog.format('%I.%I', tmn.nspname, tt.tmplname),
        CASE WHEN td.dictinitoption IS NOT NULL
          THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(td.dictinitoption, 'UTF8')), 'hex')
          ELSE NULL END,
        pg_catalog.pg_get_userbyid(td.dictowner),
        pg_catalog.obj_description(td.oid, 'pg_ts_dict')
      )
      FROM pg_catalog.pg_ts_dict td
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) td.dictnamespace
      JOIN pg_catalog.pg_ts_template tt ON tt.oid OPERATOR(pg_catalog.=) td.dicttemplate
      JOIN pg_catalog.pg_namespace tmn ON tmn.oid OPERATOR(pg_catalog.=) tt.tmplnamespace
      WHERE NOT tn.is_system OR td.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'ts_parser', tp.oid::pg_catalog.text, tn.nspname::pg_catalog.text, tp.prsname::pg_catalog.text,
        tp.prsstart::pg_catalog.regprocedure::pg_catalog.text,
        tp.prstoken::pg_catalog.regprocedure::pg_catalog.text,
        tp.prsend::pg_catalog.regprocedure::pg_catalog.text,
        tp.prsheadline::pg_catalog.regprocedure::pg_catalog.text,
        tp.prslextype::pg_catalog.regprocedure::pg_catalog.text,
        pg_catalog.obj_description(tp.oid, 'pg_ts_parser')
      )
      FROM pg_catalog.pg_ts_parser tp
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) tp.prsnamespace
      WHERE NOT tn.is_system OR tp.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'ts_template', tt.oid::pg_catalog.text, tn.nspname::pg_catalog.text, tt.tmplname::pg_catalog.text,
        tt.tmplinit::pg_catalog.regprocedure::pg_catalog.text,
        tt.tmpllexize::pg_catalog.regprocedure::pg_catalog.text,
        pg_catalog.obj_description(tt.oid, 'pg_ts_template')
      )
      FROM pg_catalog.pg_ts_template tt
      JOIN target_ns tn ON tn.oid OPERATOR(pg_catalog.=) tt.tmplnamespace
      WHERE NOT tn.is_system OR tt.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
    ) items
    `,
    [APP_SCHEMAS],
  );
  return rows.map((row) => row.item);
}

async function readExtensionsSection(db: Client): Promise<{
  records: CanonicalValue[];
  violations: OutsideGateViolation[];
  additionalPublicExtensions: string[];
  additionalPublicRelations: string[];
  additionalPublicTriggers: AdditionalPublicTrigger[];
  requiredExtensions: Record<string, RequiredExtensionSummary>;
}> {
  const records: CanonicalValue[] = [];
  const violations: OutsideGateViolation[] = [];
  const additionalPublicExtensions: string[] = [];
  const additionalPublicRelations = new Set<string>();
  const rawPublicTriggers = new Map<
    string,
    { table: string; trigger: string }
  >();
  const requiredExtensions: Record<string, RequiredExtensionSummary> = {};

  const { rows: extensions } = await db.query<{
    oid: string;
    name: string;
    schema: string;
    version: string;
    relocatable: boolean;
    owner: string;
    ownerIsDbOwner: boolean;
    comment: string | null;
    seclabels: string[];
    config: string[];
  }>(`
    WITH db AS (
      SELECT datdba FROM pg_catalog.pg_database
      WHERE datname OPERATOR(pg_catalog.=) pg_catalog.current_database()
    )
    SELECT e.oid::pg_catalog.text AS oid,
      e.extname::pg_catalog.text AS name,
      n.nspname::pg_catalog.text AS schema,
      e.extversion AS version,
      e.extrelocatable AS relocatable,
      pg_catalog.pg_get_userbyid(e.extowner) AS owner,
      (e.extowner OPERATOR(pg_catalog.=) db.datdba) AS "ownerIsDbOwner",
      pg_catalog.obj_description(e.oid, 'pg_extension') AS comment,
      ARRAY(
        SELECT pg_catalog.format('%s=%s', l.provider, l.label)
        FROM pg_catalog.pg_seclabel l
        WHERE l.classoid OPERATOR(pg_catalog.=) 'pg_catalog.pg_extension'::pg_catalog.regclass
          AND l.objoid OPERATOR(pg_catalog.=) e.oid
          AND l.objsubid OPERATOR(pg_catalog.=) 0
        ORDER BY l.provider COLLATE pg_catalog."C", l.label COLLATE pg_catalog."C"
      ) AS seclabels,
      COALESCE((
        SELECT ARRAY(
          SELECT pg_catalog.format('%I.%I:%s', cn.nspname, cc.relname, COALESCE(cfg.cond, ''))
          FROM pg_catalog.unnest(e.extconfig) WITH ORDINALITY AS k(relid, idx)
          LEFT JOIN pg_catalog.unnest(e.extcondition) WITH ORDINALITY AS cfg(cond, cidx)
            ON cfg.cidx OPERATOR(pg_catalog.=) k.idx
          JOIN pg_catalog.pg_class cc ON cc.oid OPERATOR(pg_catalog.=) k.relid
          JOIN pg_catalog.pg_namespace cn ON cn.oid OPERATOR(pg_catalog.=) cc.relnamespace
          ORDER BY k.idx
        )
      ), '{}'::pg_catalog.text[]) AS config
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) e.extnamespace
    CROSS JOIN db
    ORDER BY e.extname COLLATE pg_catalog."C", e.oid
  `);

  for (const ext of extensions) {
    records.push([
      "extension",
      ext.oid,
      ext.name,
      ext.schema,
      ext.version,
      ext.relocatable,
      ext.owner,
      ext.comment,
      ext.seclabels,
      ext.config,
    ]);
    if ((ROLE_SCHEMAS as readonly string[]).includes(ext.schema)) {
      violations.push({
        source: "boundary",
        schema: ext.schema,
        key: `extension:${ext.name}`,
        reason: `Extension ${quote(ext.name)} installed in role schema ${quote(ext.schema)}.`,
      });
    }
    if (REQUIRED_EXTENSION_SET.has(ext.name)) {
      requiredExtensions[ext.name] = {
        name: ext.name,
        schema: ext.schema,
        version: ext.version,
        relocatable: ext.relocatable,
        ownerIsDbOwner: ext.ownerIsDbOwner,
        owner: ext.owner,
        comment: ext.comment,
        seclabels: ext.seclabels,
        config: ext.config,
        members: [],
      };
    } else if (ext.schema === "public") {
      additionalPublicExtensions.push(ext.name);
    }
  }

  // Walk every actual deptype = 'e' membership edge in pg_depend and capture full
  // definitions, signatures, attachments, ACLs, comments, and security labels.
  const { rows: members } = await db.query<{
    extName: string;
    className: string;
    objOid: string;
    objsubid: number;
    kind: string;
    schema: string;
    relname: string | null;
    tgname: string | null;
    identity: string;
    definition: string | null;
    ownerIsDbOwner: boolean;
    owner: string;
    acl: string[];
    comment: string | null;
    seclabels: string[];
    subobjects: CanonicalValue;
  }>(
    `
    ${CLASSIFY_CTE},
    edges AS MATERIALIZED (
      SELECT e.extname::pg_catalog.text AS ext_name,
        cl.relname::pg_catalog.text AS class_name,
        d.classid, d.objid, d.objsubid
      FROM pg_catalog.pg_depend d
      JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
      JOIN pg_catalog.pg_class cl ON cl.oid OPERATOR(pg_catalog.=) d.classid
      WHERE d.refclassid OPERATOR(pg_catalog.=) 'pg_catalog.pg_extension'::pg_catalog.regclass
        AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
    )
    SELECT ed.ext_name AS "extName",
      ed.class_name AS "className",
      ed.objid::pg_catalog.text AS "objOid",
      ed.objsubid::pg_catalog.int4 AS objsubid,
      COALESCE(id.type, ed.class_name) AS kind,
      COALESCE(rns.schema, ns.schema, '') AS schema,
      (CASE
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
          THEN (SELECT c.relname::pg_catalog.text FROM pg_catalog.pg_class c WHERE c.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_trigger'::pg_catalog.regclass
          THEN (SELECT c.relname::pg_catalog.text FROM pg_catalog.pg_trigger tg JOIN pg_catalog.pg_class c ON c.oid OPERATOR(pg_catalog.=) tg.tgrelid WHERE tg.oid OPERATOR(pg_catalog.=) ed.objid)
        ELSE NULL
      END) AS relname,
      (CASE
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_trigger'::pg_catalog.regclass
          THEN (SELECT tg.tgname::pg_catalog.text FROM pg_catalog.pg_trigger tg WHERE tg.oid OPERATOR(pg_catalog.=) ed.objid)
        ELSE NULL
      END) AS tgname,
      COALESCE(id.identity, ed.objid::pg_catalog.text) AS identity,
      (CASE
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass THEN (
          SELECT CASE
            WHEN p.prokind OPERATOR(pg_catalog.=) ANY(ARRAY['f','p']::pg_catalog."char"[])
              AND l.lanname OPERATOR(pg_catalog.<>) 'c'::pg_catalog.name
              AND l.lanname OPERATOR(pg_catalog.<>) 'internal'::pg_catalog.name
            THEN pg_catalog.pg_get_functiondef(p.oid)
            ELSE pg_catalog.jsonb_build_array(
              p.prokind::pg_catalog.text, l.lanname::pg_catalog.text,
              pg_catalog.pg_get_function_arguments(p.oid),
              CASE WHEN p.prokind OPERATOR(pg_catalog.=) 'p'::pg_catalog."char" THEN NULL
                ELSE pg_catalog.pg_get_function_result(p.oid) END,
              p.prosecdef, p.proleakproof, p.proisstrict, p.proretset,
              p.provolatile::pg_catalog.text, p.proparallel::pg_catalog.text,
              p.proconfig, p.prosrc, p.probin
            )::pg_catalog.text
          END
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_language l ON l.oid OPERATOR(pg_catalog.=) p.prolang
          WHERE p.oid OPERATOR(pg_catalog.=) ed.objid
        )
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass THEN (
          SELECT CASE
            WHEN c.relkind OPERATOR(pg_catalog.=) ANY(ARRAY['v','m']::pg_catalog."char"[])
              THEN pg_catalog.pg_get_viewdef(c.oid, true)
            WHEN c.relkind OPERATOR(pg_catalog.=) 'p'::pg_catalog."char"
              THEN pg_catalog.pg_get_partkeydef(c.oid)
            WHEN c.relkind OPERATOR(pg_catalog.=) ANY(ARRAY['i','I']::pg_catalog."char"[])
              THEN pg_catalog.pg_get_indexdef(c.oid, 0, true)
            ELSE c.relkind::pg_catalog.text
          END
          FROM pg_catalog.pg_class c WHERE c.oid OPERATOR(pg_catalog.=) ed.objid
        )
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_trigger'::pg_catalog.regclass THEN (
          SELECT pg_catalog.pg_get_triggerdef(g.oid, true) || ':' || g.tgenabled::pg_catalog.text
          FROM pg_catalog.pg_trigger g WHERE g.oid OPERATOR(pg_catalog.=) ed.objid
        )
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass THEN (
          SELECT pg_catalog.jsonb_build_array(
            o.oprname::pg_catalog.text, o.oprkind::pg_catalog.text,
            o.oprcanmerge, o.oprcanhash,
            CASE WHEN o.oprleft OPERATOR(pg_catalog.<>) 0::pg_catalog.oid THEN pg_catalog.format_type(o.oprleft, -1) ELSE NULL END,
            CASE WHEN o.oprright OPERATOR(pg_catalog.<>) 0::pg_catalog.oid THEN pg_catalog.format_type(o.oprright, -1) ELSE NULL END,
            pg_catalog.format_type(o.oprresult, -1),
            o.oprcode::pg_catalog.regprocedure::pg_catalog.text,
            o.oprcom::pg_catalog.regoperator::pg_catalog.text,
            o.oprnegate::pg_catalog.regoperator::pg_catalog.text,
            o.oprrest::pg_catalog.regprocedure::pg_catalog.text,
            o.oprjoin::pg_catalog.regprocedure::pg_catalog.text
          )::pg_catalog.text
          FROM pg_catalog.pg_operator o WHERE o.oid OPERATOR(pg_catalog.=) ed.objid
        )
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass THEN (
          SELECT pg_catalog.jsonb_build_array(
            t.typtype::pg_catalog.text, t.typlen, t.typbyval, t.typalign::pg_catalog.text,
            t.typstorage::pg_catalog.text, t.typnotnull,
            CASE WHEN t.typbasetype OPERATOR(pg_catalog.<>) 0::pg_catalog.oid THEN pg_catalog.format_type(t.typbasetype, t.typtypmod) ELSE NULL END,
            pg_catalog.pg_get_expr(t.typdefaultbin, 0),
            t.typmodin::pg_catalog.regprocedure::pg_catalog.text,
            t.typmodout::pg_catalog.regprocedure::pg_catalog.text,
            ARRAY(SELECT en.enumlabel::pg_catalog.text FROM pg_catalog.pg_enum en WHERE en.enumtypid OPERATOR(pg_catalog.=) t.oid ORDER BY en.enumsortorder)
          )::pg_catalog.text
          FROM pg_catalog.pg_type t WHERE t.oid OPERATOR(pg_catalog.=) ed.objid
        )
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_cast'::pg_catalog.regclass THEN (
          SELECT pg_catalog.jsonb_build_array(
            pg_catalog.format_type(ca.castsource, -1),
            pg_catalog.format_type(ca.casttarget, -1),
            ca.castfunc::pg_catalog.regprocedure::pg_catalog.text,
            ca.castcontext::pg_catalog.text,
            ca.castmethod::pg_catalog.text
          )::pg_catalog.text
          FROM pg_catalog.pg_cast ca WHERE ca.oid OPERATOR(pg_catalog.=) ed.objid
        )
        ELSE NULL
      END) AS definition,
      COALESCE((CASE
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
          THEN (SELECT c.relowner OPERATOR(pg_catalog.=) db.datdba FROM pg_catalog.pg_class c, db WHERE c.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
          THEN (SELECT p.proowner OPERATOR(pg_catalog.=) db.datdba FROM pg_catalog.pg_proc p, db WHERE p.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass
          THEN (SELECT t.typowner OPERATOR(pg_catalog.=) db.datdba FROM pg_catalog.pg_type t, db WHERE t.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass
          THEN (SELECT o.oprowner OPERATOR(pg_catalog.=) db.datdba FROM pg_catalog.pg_operator o, db WHERE o.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_namespace'::pg_catalog.regclass
          THEN (SELECT n.nspowner OPERATOR(pg_catalog.=) db.datdba FROM pg_catalog.pg_namespace n, db WHERE n.oid OPERATOR(pg_catalog.=) ed.objid)
        ELSE true
      END), true) AS "ownerIsDbOwner",
      COALESCE((CASE
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
          THEN (SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c WHERE c.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
          THEN (SELECT pg_catalog.pg_get_userbyid(p.proowner) FROM pg_catalog.pg_proc p WHERE p.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass
          THEN (SELECT pg_catalog.pg_get_userbyid(t.typowner) FROM pg_catalog.pg_type t WHERE t.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass
          THEN (SELECT pg_catalog.pg_get_userbyid(o.oprowner) FROM pg_catalog.pg_operator o WHERE o.oid OPERATOR(pg_catalog.=) ed.objid)
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_namespace'::pg_catalog.regclass
          THEN (SELECT pg_catalog.pg_get_userbyid(n.nspowner) FROM pg_catalog.pg_namespace n WHERE n.oid OPERATOR(pg_catalog.=) ed.objid)
        ELSE ''
      END), '') AS owner,
      COALESCE((CASE
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass THEN (
          SELECT CASE WHEN c.relacl IS NULL THEN '{}'::pg_catalog.text[]
            ELSE ARRAY(
              SELECT acl_entry FROM (
                SELECT pg_catalog.format('%s->%s:%s:%s',
                  CASE WHEN x.grantor OPERATOR(pg_catalog.=) db.datdba THEN 'owner' ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantor) END,
                  CASE WHEN x.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'PUBLIC'
                    WHEN x.grantee OPERATOR(pg_catalog.=) db.datdba THEN 'owner'
                    ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantee) END,
                  x.privilege_type, x.is_grantable) AS acl_entry
                FROM pg_catalog.aclexplode(c.relacl) x, db
              ) acls
              ORDER BY acl_entry COLLATE pg_catalog."C"
            ) END
          FROM pg_catalog.pg_class c WHERE c.oid OPERATOR(pg_catalog.=) ed.objid
        )
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass THEN (
          SELECT CASE WHEN p.proacl IS NULL THEN '{}'::pg_catalog.text[]
            ELSE ARRAY(
              SELECT acl_entry FROM (
                SELECT pg_catalog.format('%s->%s:%s:%s',
                  CASE WHEN x.grantor OPERATOR(pg_catalog.=) db.datdba THEN 'owner' ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantor) END,
                  CASE WHEN x.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'PUBLIC'
                    WHEN x.grantee OPERATOR(pg_catalog.=) db.datdba THEN 'owner'
                    ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantee) END,
                  x.privilege_type, x.is_grantable) AS acl_entry
                FROM pg_catalog.aclexplode(p.proacl) x, db
              ) acls
              ORDER BY acl_entry COLLATE pg_catalog."C"
            ) END
          FROM pg_catalog.pg_proc p WHERE p.oid OPERATOR(pg_catalog.=) ed.objid
        )
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass THEN (
          SELECT CASE WHEN t.typacl IS NULL THEN '{}'::pg_catalog.text[]
            ELSE ARRAY(
              SELECT acl_entry FROM (
                SELECT pg_catalog.format('%s->%s:%s:%s',
                  CASE WHEN x.grantor OPERATOR(pg_catalog.=) db.datdba THEN 'owner' ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantor) END,
                  CASE WHEN x.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'PUBLIC'
                    WHEN x.grantee OPERATOR(pg_catalog.=) db.datdba THEN 'owner'
                    ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantee) END,
                  x.privilege_type, x.is_grantable) AS acl_entry
                FROM pg_catalog.aclexplode(t.typacl) x, db
              ) acls
              ORDER BY acl_entry COLLATE pg_catalog."C"
            ) END
          FROM pg_catalog.pg_type t WHERE t.oid OPERATOR(pg_catalog.=) ed.objid
        )
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_namespace'::pg_catalog.regclass THEN (
          SELECT CASE WHEN n.nspacl IS NULL THEN '{}'::pg_catalog.text[]
            ELSE ARRAY(
              SELECT acl_entry FROM (
                SELECT pg_catalog.format('%s->%s:%s:%s',
                  CASE WHEN x.grantor OPERATOR(pg_catalog.=) db.datdba THEN 'owner' ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantor) END,
                  CASE WHEN x.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'PUBLIC'
                    WHEN x.grantee OPERATOR(pg_catalog.=) db.datdba THEN 'owner'
                    ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantee) END,
                  x.privilege_type, x.is_grantable) AS acl_entry
                FROM pg_catalog.aclexplode(n.nspacl) x, db
              ) acls
              ORDER BY acl_entry COLLATE pg_catalog."C"
            ) END
          FROM pg_catalog.pg_namespace n WHERE n.oid OPERATOR(pg_catalog.=) ed.objid
        )
        ELSE '{}'::pg_catalog.text[]
      END), '{}'::pg_catalog.text[]) AS acl,
      (SELECT d.description FROM pg_catalog.pg_description d
       WHERE d.classoid OPERATOR(pg_catalog.=) ed.classid
         AND d.objoid OPERATOR(pg_catalog.=) ed.objid
         AND d.objsubid OPERATOR(pg_catalog.=) ed.objsubid) AS comment,
      ARRAY(
        SELECT pg_catalog.format('%s=%s', l.provider, l.label)
        FROM pg_catalog.pg_seclabel l
        WHERE l.classoid OPERATOR(pg_catalog.=) ed.classid
          AND l.objoid OPERATOR(pg_catalog.=) ed.objid
          AND l.objsubid OPERATOR(pg_catalog.=) ed.objsubid
        ORDER BY l.provider COLLATE pg_catalog."C", l.label COLLATE pg_catalog."C"
      ) AS seclabels,
      (CASE
        WHEN ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass THEN (
          SELECT pg_catalog.jsonb_build_object(
            'columns', COALESCE((
              SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_array(
                  a.attnum, a.attname::pg_catalog.text,
                  pg_catalog.format_type(a.atttypid, a.atttypmod),
                  a.attnotnull, pg_catalog.pg_get_expr(ad.adbin, a.attrelid, true),
                  ${explodeAclSql("a.attacl")},
                  pg_catalog.col_description(ed.objid, a.attnum),
                  ${seclabelsSql("pg_catalog.pg_class", "ed.objid", "a.attnum")}
                ) ORDER BY a.attnum
              )
              FROM pg_catalog.pg_attribute a
              LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid OPERATOR(pg_catalog.=) ed.objid AND ad.adnum OPERATOR(pg_catalog.=) a.attnum
              WHERE a.attrelid OPERATOR(pg_catalog.=) ed.objid AND a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped
            ), '[]'::pg_catalog.jsonb),
            'constraints', COALESCE((
              SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_array(
                  co.oid::pg_catalog.text, co.conname::pg_catalog.text, co.contype::pg_catalog.text,
                  pg_catalog.pg_get_constraintdef(co.oid, true),
                  pg_catalog.obj_description(co.oid, 'pg_constraint')
                ) ORDER BY co.conname COLLATE pg_catalog."C"
              )
              FROM pg_catalog.pg_constraint co WHERE co.conrelid OPERATOR(pg_catalog.=) ed.objid
            ), '[]'::pg_catalog.jsonb),
            'indexes', COALESCE((
              SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_array(
                  ix.oid::pg_catalog.text, ix.relname::pg_catalog.text,
                  pg_catalog.pg_get_indexdef(ix.oid, 0, true),
                  i.indisvalid, i.indisready,
                  pg_catalog.obj_description(ix.oid, 'pg_class')
                ) ORDER BY ix.relname COLLATE pg_catalog."C"
              )
              FROM pg_catalog.pg_index i
              JOIN pg_catalog.pg_class ix ON ix.oid OPERATOR(pg_catalog.=) i.indexrelid
              WHERE i.indrelid OPERATOR(pg_catalog.=) ed.objid
            ), '[]'::pg_catalog.jsonb),
            'triggers', COALESCE((
              SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_array(
                  tg.oid::pg_catalog.text, tg.tgname::pg_catalog.text, tg.tgenabled::pg_catalog.text,
                  pg_catalog.pg_get_triggerdef(tg.oid, true),
                  pg_catalog.obj_description(tg.oid, 'pg_trigger'),
                  EXISTS (
                    SELECT FROM pg_catalog.pg_depend td
                    WHERE td.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_trigger'::pg_catalog.regclass
                      AND td.objid OPERATOR(pg_catalog.=) tg.oid
                      AND td.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
                  )
                ) ORDER BY tg.tgname COLLATE pg_catalog."C"
              )
              FROM pg_catalog.pg_trigger tg
              WHERE tg.tgrelid OPERATOR(pg_catalog.=) ed.objid AND NOT tg.tgisinternal
            ), '[]'::pg_catalog.jsonb),
            'rules', COALESCE((
              SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_array(
                  rw.oid::pg_catalog.text, rw.rulename::pg_catalog.text, rw.ev_enabled::pg_catalog.text,
                  pg_catalog.pg_get_ruledef(rw.oid, true),
                  pg_catalog.obj_description(rw.oid, 'pg_rewrite')
                ) ORDER BY rw.rulename COLLATE pg_catalog."C"
              )
              FROM pg_catalog.pg_rewrite rw
              WHERE rw.ev_class OPERATOR(pg_catalog.=) ed.objid
                AND rw.rulename OPERATOR(pg_catalog.<>) '_RETURN'::pg_catalog.name
            ), '[]'::pg_catalog.jsonb),
            'policies', COALESCE((
              SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_array(
                  po.oid::pg_catalog.text, po.polname::pg_catalog.text, po.polcmd::pg_catalog.text,
                  po.polpermissive,
                  pg_catalog.pg_get_expr(po.polqual, ed.objid, true),
                  pg_catalog.pg_get_expr(po.polwithcheck, ed.objid, true),
                  pg_catalog.obj_description(po.oid, 'pg_policy')
                ) ORDER BY po.polname COLLATE pg_catalog."C"
              )
              FROM pg_catalog.pg_policy po WHERE po.polrelid OPERATOR(pg_catalog.=) ed.objid
            ), '[]'::pg_catalog.jsonb)
          )
        )
        ELSE NULL
      END) AS subobjects
    FROM edges ed
    LEFT JOIN root_owner ro ON ro.classid OPERATOR(pg_catalog.=) ed.classid AND ro.objid OPERATOR(pg_catalog.=) ed.objid
    LEFT JOIN obj_ns ns ON ns.classid OPERATOR(pg_catalog.=) ed.classid AND ns.objid OPERATOR(pg_catalog.=) ed.objid
    LEFT JOIN obj_ns rns ON rns.classid OPERATOR(pg_catalog.=) ro.root_class AND rns.objid OPERATOR(pg_catalog.=) ro.root_oid
    CROSS JOIN LATERAL pg_catalog.pg_identify_object(ed.classid, ed.objid, ed.objsubid) id
    ORDER BY ed.ext_name COLLATE pg_catalog."C", ed.class_name COLLATE pg_catalog."C", id.identity COLLATE pg_catalog."C", ed.objid, ed.objsubid
  `,
    [REQUIRED_PUBLIC_EXTENSIONS],
  );

  for (const m of members) {
    records.push([
      "extension_member",
      m.extName,
      m.className,
      m.objOid,
      m.objsubid,
      m.kind,
      m.schema,
      m.identity,
      m.definition,
      m.owner,
      m.acl,
      m.comment,
      m.seclabels,
      m.subobjects,
    ]);
    if ((ROLE_SCHEMAS as readonly string[]).includes(m.schema)) {
      violations.push({
        source: "boundary",
        schema: m.schema,
        key: `extension_member:${m.extName}:${m.identity}`,
        reason: `Extension member ${m.identity} of ${quote(m.extName)} lives in role schema ${quote(m.schema)}.`,
      });
    }
    if (REQUIRED_EXTENSION_SET.has(m.extName)) {
      requiredExtensions[m.extName]?.members.push({
        kind: m.kind,
        schema: m.schema,
        identity: m.identity,
        definition: m.definition,
        ownerIsDbOwner: m.ownerIsDbOwner,
        owner: m.owner,
        acl: m.acl,
        comment: m.comment,
        seclabels: m.seclabels,
      });
    } else if (m.schema === "public") {
      if (m.className === "pg_class" && m.relname) {
        additionalPublicRelations.add(m.relname);
        if (
          m.subobjects &&
          typeof m.subobjects === "object" &&
          !Array.isArray(m.subobjects) &&
          Array.isArray(m.subobjects.triggers)
        ) {
          for (const trig of m.subobjects.triggers) {
            if (Array.isArray(trig) && typeof trig[1] === "string") {
              rawPublicTriggers.set(`${m.relname}\0${trig[1]}`, {
                table: m.relname,
                trigger: trig[1],
              });
            }
          }
        }
      } else if (m.className === "pg_trigger" && m.relname && m.tgname) {
        rawPublicTriggers.set(`${m.relname}\0${m.tgname}`, {
          table: m.relname,
          trigger: m.tgname,
        });
      }
    }
  }

  for (const summary of Object.values(requiredExtensions)) {
    summary.members.sort(
      (a, b) =>
        cmp(a.kind, b.kind) ||
        cmp(a.schema, b.schema) ||
        cmp(a.identity, b.identity),
    );
  }

  // Also refuse any subobject in a role schema that has a direct deptype = 'e' edge
  // even when its parent class was not itself an extension member (e.g. ALTER TRIGGER ... DEPENDS ON EXTENSION).
  const { rows: roleSubMembers } = await db.query<{
    schema: string;
    extName: string;
    identity: string;
  }>(
    `
    ${CLASSIFY_CTE}
    SELECT schema, "extName", identity FROM (
      SELECT COALESCE(rns.schema, ns.schema) AS schema,
        ed.extname::pg_catalog.text AS "extName",
        COALESCE(id.identity, ed.objid::pg_catalog.text) AS identity
      FROM ext_direct ed
      LEFT JOIN obj_ns ns ON ns.classid OPERATOR(pg_catalog.=) ed.classid AND ns.objid OPERATOR(pg_catalog.=) ed.objid
      LEFT JOIN root_owner ro ON ro.classid OPERATOR(pg_catalog.=) ed.classid AND ro.objid OPERATOR(pg_catalog.=) ed.objid
      LEFT JOIN obj_ns rns ON rns.classid OPERATOR(pg_catalog.=) ro.root_class AND rns.objid OPERATOR(pg_catalog.=) ro.root_oid
      CROSS JOIN LATERAL pg_catalog.pg_identify_object(ed.classid, ed.objid, 0) id
      WHERE COALESCE(rns.schema, ns.schema) OPERATOR(pg_catalog.=) ANY($2::pg_catalog.text[])
    ) role_sub
    ORDER BY schema COLLATE pg_catalog."C", "extName" COLLATE pg_catalog."C", identity COLLATE pg_catalog."C"
    `,
    [REQUIRED_PUBLIC_EXTENSIONS, ROLE_SCHEMAS],
  );
  for (const row of roleSubMembers) {
    const key = `extension_member:${row.extName}:${row.identity}`;
    if (!violations.some((v) => v.key === key && v.schema === row.schema)) {
      violations.push({
        source: "boundary",
        schema: row.schema,
        key,
        reason: `Extension dependency ${row.identity} of ${quote(row.extName)} lives in role schema ${quote(row.schema)}.`,
      });
    }
  }

  const additionalPublicTriggers: AdditionalPublicTrigger[] = [];
  if (rawPublicTriggers.size > 0) {
    const entries = [...rawPublicTriggers.values()].sort(
      (a, b) => cmp(a.table, b.table) || cmp(a.trigger, b.trigger),
    );
    await db.query(
      "SELECT pg_catalog.set_config('quote_all_identifiers', 'off', true)",
    );
    try {
      const { rows: formatted } = await db.query<{
        table: string;
        trigger: string;
        outcomeKey: string;
      }>(
        `SELECT t1.tbl AS "table", t2.trg AS trigger,
           pg_catalog.format('%I.%I.%I', 'public'::pg_catalog.name, t1.tbl, t2.trg) AS "outcomeKey"
         FROM pg_catalog.unnest($1::pg_catalog.text[]) WITH ORDINALITY AS t1(tbl, ord)
         JOIN pg_catalog.unnest($2::pg_catalog.text[]) WITH ORDINALITY AS t2(trg, ord)
           ON t1.ord OPERATOR(pg_catalog.=) t2.ord
         ORDER BY t1.ord`,
        [entries.map((e) => e.table), entries.map((e) => e.trigger)],
      );
      for (const row of formatted) {
        additionalPublicTriggers.push({
          schema: "public",
          table: row.table,
          trigger: row.trigger,
          outcomeKey: row.outcomeKey,
        });
      }
    } finally {
      await db
        .query(
          "SELECT pg_catalog.set_config('quote_all_identifiers', 'on', true)",
        )
        .catch(() => {});
    }
  }

  return {
    records,
    violations,
    additionalPublicExtensions: additionalPublicExtensions.sort(cmp),
    additionalPublicRelations: [...additionalPublicRelations].sort(cmp),
    additionalPublicTriggers,
    requiredExtensions,
  };
}

async function readDatabaseWideSection(
  db: Client,
  hookRecords: CanonicalValue[],
): Promise<{
  records: CanonicalValue[];
  violations: OutsideGateViolation[];
}> {
  const violations: OutsideGateViolation[] = [];
  const { rows } = await db.query<{ item: CanonicalValue }>(`
    WITH ext_map AS MATERIALIZED (
      SELECT d.classid, d.objid, e.extname::pg_catalog.text AS extname
      FROM pg_catalog.pg_depend d
      JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
      WHERE d.refclassid OPERATOR(pg_catalog.=) 'pg_catalog.pg_extension'::pg_catalog.regclass
        AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
    ),
    db AS MATERIALIZED (
      SELECT d.* FROM pg_catalog.pg_database d
      WHERE d.datname OPERATOR(pg_catalog.=) pg_catalog.current_database()
    )
    SELECT item FROM (
      SELECT pg_catalog.jsonb_build_array(
        'cast', ca.oid::pg_catalog.text,
        pg_catalog.format_type(ca.castsource, -1),
        pg_catalog.format_type(ca.casttarget, -1),
        ca.castfunc::pg_catalog.regprocedure::pg_catalog.text,
        ca.castcontext::pg_catalog.text,
        ca.castmethod::pg_catalog.text,
        pg_catalog.obj_description(ca.oid, 'pg_cast'),
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_cast'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) ca.oid LIMIT 1)
      ) AS item
      FROM pg_catalog.pg_cast ca
      WHERE ca.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'operator', o.oid::pg_catalog.text, n.nspname::pg_catalog.text, o.oprname::pg_catalog.text,
        o.oprkind::pg_catalog.text, o.oprcanmerge, o.oprcanhash,
        CASE WHEN o.oprleft OPERATOR(pg_catalog.<>) 0::pg_catalog.oid THEN pg_catalog.format_type(o.oprleft, -1) ELSE NULL END,
        CASE WHEN o.oprright OPERATOR(pg_catalog.<>) 0::pg_catalog.oid THEN pg_catalog.format_type(o.oprright, -1) ELSE NULL END,
        pg_catalog.format_type(o.oprresult, -1),
        o.oprcode::pg_catalog.regprocedure::pg_catalog.text,
        o.oprcom::pg_catalog.regoperator::pg_catalog.text,
        o.oprnegate::pg_catalog.regoperator::pg_catalog.text,
        o.oprrest::pg_catalog.regprocedure::pg_catalog.text,
        o.oprjoin::pg_catalog.regprocedure::pg_catalog.text,
        pg_catalog.pg_get_userbyid(o.oprowner),
        pg_catalog.obj_description(o.oid, 'pg_operator'),
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) o.oid LIMIT 1)
      )
      FROM pg_catalog.pg_operator o
      JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) o.oprnamespace
      WHERE o.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'access_method', am.oid::pg_catalog.text, am.amname::pg_catalog.text,
        am.amtype::pg_catalog.text, am.amhandler::pg_catalog.regprocedure::pg_catalog.text,
        pg_catalog.obj_description(am.oid, 'pg_am'),
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_am'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) am.oid LIMIT 1)
      )
      FROM pg_catalog.pg_am am
      WHERE am.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'transform', tr.oid::pg_catalog.text,
        pg_catalog.format_type(tr.trftype, -1),
        l.lanname::pg_catalog.text,
        tr.trffromsql::pg_catalog.regprocedure::pg_catalog.text,
        tr.trftosql::pg_catalog.regprocedure::pg_catalog.text,
        pg_catalog.obj_description(tr.oid, 'pg_transform'),
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_transform'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) tr.oid LIMIT 1)
      )
      FROM pg_catalog.pg_transform tr
      JOIN pg_catalog.pg_language l ON l.oid OPERATOR(pg_catalog.=) tr.trflang
      WHERE tr.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'language', l.oid::pg_catalog.text, l.lanname::pg_catalog.text,
        pg_catalog.pg_get_userbyid(l.lanowner),
        l.lanispl, l.lanpltrusted,
        l.lanplcallfoid::pg_catalog.regprocedure::pg_catalog.text,
        l.laninline::pg_catalog.regprocedure::pg_catalog.text,
        l.lanvalidator::pg_catalog.regprocedure::pg_catalog.text,
        ${explodeAclSql("l.lanacl")},
        pg_catalog.obj_description(l.oid, 'pg_language'),
        ${seclabelsSql("pg_catalog.pg_language", "l.oid")},
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_language'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) l.oid LIMIT 1)
      )
      FROM pg_catalog.pg_language l
      WHERE l.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
         OR l.lanacl IS NOT NULL
         OR pg_catalog.obj_description(l.oid, 'pg_language') IS NOT NULL
         OR EXISTS (
           SELECT FROM pg_catalog.pg_seclabel sl
           WHERE sl.classoid OPERATOR(pg_catalog.=) 'pg_catalog.pg_language'::pg_catalog.regclass
             AND sl.objoid OPERATOR(pg_catalog.=) l.oid
         )

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'fdw', f.oid::pg_catalog.text, f.fdwname::pg_catalog.text,
        pg_catalog.pg_get_userbyid(f.fdwowner),
        f.fdwhandler::pg_catalog.regprocedure::pg_catalog.text,
        f.fdwvalidator::pg_catalog.regprocedure::pg_catalog.text,
        CASE WHEN f.fdwoptions IS NOT NULL
          THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(f.fdwoptions::pg_catalog.text, 'UTF8')), 'hex')
          ELSE NULL END,
        ${explodeAclSql("f.fdwacl")},
        pg_catalog.obj_description(f.oid, 'pg_foreign_data_wrapper'),
        ${seclabelsSql("pg_catalog.pg_foreign_data_wrapper", "f.oid")},
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_foreign_data_wrapper'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) f.oid LIMIT 1)
      )
      FROM pg_catalog.pg_foreign_data_wrapper f

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'foreign_server', s.oid::pg_catalog.text, s.srvname::pg_catalog.text,
        f.fdwname::pg_catalog.text,
        pg_catalog.pg_get_userbyid(s.srvowner),
        s.srvtype, s.srvversion,
        CASE WHEN s.srvoptions IS NOT NULL
          THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(s.srvoptions::pg_catalog.text, 'UTF8')), 'hex')
          ELSE NULL END,
        ${explodeAclSql("s.srvacl")},
        pg_catalog.obj_description(s.oid, 'pg_foreign_server'),
        ${seclabelsSql("pg_catalog.pg_foreign_server", "s.oid")},
        (SELECT em.extname FROM ext_map em
         WHERE em.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_foreign_server'::pg_catalog.regclass
           AND em.objid OPERATOR(pg_catalog.=) s.oid LIMIT 1)
      )
      FROM pg_catalog.pg_foreign_server s
      JOIN pg_catalog.pg_foreign_data_wrapper f ON f.oid OPERATOR(pg_catalog.=) s.srvfdw

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'user_mapping', um.umid::pg_catalog.text, um.srvname::pg_catalog.text,
        CASE WHEN um.umuser OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'PUBLIC'
          ELSE 'role:' || pg_catalog.pg_get_userbyid(um.umuser) END,
        CASE WHEN um.umoptions IS NOT NULL
          THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(um.umoptions::pg_catalog.text, 'UTF8')), 'hex')
          ELSE NULL END
      )
      FROM pg_catalog.pg_user_mappings um

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'publication', pub.oid::pg_catalog.text, pub.pubname::pg_catalog.text,
        pg_catalog.pg_get_userbyid(pub.pubowner),
        pub.puballtables, pub.pubinsert, pub.pubupdate, pub.pubdelete, pub.pubtruncate, pub.pubviaroot,
        pg_catalog.obj_description(pub.oid, 'pg_publication'),
        ${seclabelsSql("pg_catalog.pg_publication", "pub.oid")},
        ARRAY(
          SELECT n.nspname::pg_catalog.text
          FROM pg_catalog.pg_publication_namespace pn
          JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) pn.pnnspid
          WHERE pn.pnpubid OPERATOR(pg_catalog.=) pub.oid
          ORDER BY n.nspname COLLATE pg_catalog."C"
        ),
        ARRAY(
          SELECT pg_catalog.format('%I.%I:%s:%s',
            rn.nspname, rc.relname,
            COALESCE(ARRAY(
              SELECT a.attname::pg_catalog.text
              FROM pg_catalog.unnest(pr.prattrs::pg_catalog.int2[]) AS pubatt(num)
              JOIN pg_catalog.pg_attribute a ON a.attrelid OPERATOR(pg_catalog.=) rc.oid AND a.attnum OPERATOR(pg_catalog.=) pubatt.num
              ORDER BY a.attnum
            )::pg_catalog.text, ''),
            COALESCE(pg_catalog.pg_get_expr(pr.prqual, rc.oid, true), '')
          )
          FROM pg_catalog.pg_publication_rel pr
          JOIN pg_catalog.pg_class rc ON rc.oid OPERATOR(pg_catalog.=) pr.prrelid
          JOIN pg_catalog.pg_namespace rn ON rn.oid OPERATOR(pg_catalog.=) rc.relnamespace
          WHERE pr.prpubid OPERATOR(pg_catalog.=) pub.oid
          ORDER BY rn.nspname COLLATE pg_catalog."C", rc.relname COLLATE pg_catalog."C"
        )
      )
      FROM pg_catalog.pg_publication pub

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'large_object', lm.oid::pg_catalog.text,
        pg_catalog.pg_get_userbyid(lm.lomowner),
        ${explodeAclSql("lm.lomacl")},
        pg_catalog.obj_description(lm.oid, 'pg_largeobject'),
        ${seclabelsSql("pg_catalog.pg_largeobject", "lm.oid")}
      )
      FROM pg_catalog.pg_largeobject_metadata lm

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'database',
        pg_catalog.pg_get_userbyid(db.datdba),
        db.datcollate, db.datctype, db.datlocprovider::pg_catalog.text,
        db.datlocale, db.daticurules,
        ${explodeAclSql("db.datacl")},
        pg_catalog.shobj_description(db.oid, 'pg_database'),
        COALESCE((
          SELECT pg_catalog.jsonb_agg(
            pg_catalog.jsonb_build_array(l.provider, l.label)
            ORDER BY l.provider COLLATE pg_catalog."C", l.label COLLATE pg_catalog."C"
          )
          FROM pg_catalog.pg_shseclabel l
          WHERE l.classoid OPERATOR(pg_catalog.=) 'pg_catalog.pg_database'::pg_catalog.regclass
            AND l.objoid OPERATOR(pg_catalog.=) db.oid
        ), '[]'::pg_catalog.jsonb)
      )
      FROM db
    ) items
  `);

  // Check publications with puballtables = true: a database-wide publication publishing
  // ALL tables crosses into application tables automatically.
  const { rows: allTablePubs } = await db.query<{ name: string }>(`
    SELECT pubname::pg_catalog.text AS name
    FROM pg_catalog.pg_publication
    WHERE puballtables
    ORDER BY pubname COLLATE pg_catalog."C"
  `);
  for (const pub of allTablePubs) {
    violations.push({
      source: "boundary",
      schema: "public",
      key: `publication:${pub.name}`,
      reason: `Publication ${quote(pub.name)} publishes FOR ALL TABLES across application schemas.`,
    });
  }

  return {
    records: [...hookRecords, ...rows.map((r) => r.item)],
    violations,
  };
}

async function readEdgesAndOverlapSection(
  db: Client,
  layout: "pre-move" | "split",
): Promise<{
  records: CanonicalValue[];
  violations: OutsideGateViolation[];
}> {
  const violations: OutsideGateViolation[] = [];

  // 1. Overlap check: no application placement root (or owned subobject) may be attached
  // to any extension (deptype = 'e'), pre-move or post-move.
  const { rows: overlaps } = await db.query<{
    schema: string;
    identity: string;
    extName: string;
  }>(
    `
    ${CLASSIFY_CTE}
    SELECT ns.schema,
      COALESCE(id.identity, ed.objid::pg_catalog.text) AS identity,
      ed.extname::pg_catalog.text AS "extName"
    FROM ext_direct ed
    LEFT JOIN root_owner ro ON ro.classid OPERATOR(pg_catalog.=) ed.classid AND ro.objid OPERATOR(pg_catalog.=) ed.objid
    JOIN obj_ns ns ON ns.classid OPERATOR(pg_catalog.=) COALESCE(ro.root_class, ed.classid)
      AND ns.objid OPERATOR(pg_catalog.=) COALESCE(ro.root_oid, ed.objid)
    CROSS JOIN LATERAL pg_catalog.pg_identify_object(ed.classid, ed.objid, 0) id
    WHERE (
      ns.schema OPERATOR(pg_catalog.=) ANY($2::pg_catalog.text[])
      OR (
        ns.schema OPERATOR(pg_catalog.=) 'public'::pg_catalog.text
        AND (
          (COALESCE(ro.root_class, ed.classid) OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
            AND EXISTS (
              SELECT FROM pg_catalog.pg_class c
              WHERE c.oid OPERATOR(pg_catalog.=) COALESCE(ro.root_oid, ed.objid)
                AND c.relname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($3::pg_catalog.text[])
            ))
          OR ($4::pg_catalog.bool AND COALESCE(ro.root_class, ed.classid) OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass
            AND EXISTS (
              SELECT FROM pg_catalog.pg_type t
              WHERE t.oid OPERATOR(pg_catalog.=) COALESCE(ro.root_oid, ed.objid)
                AND t.typname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($5::pg_catalog.text[])
            ))
          OR ($4::pg_catalog.bool AND COALESCE(ro.root_class, ed.classid) OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
            AND EXISTS (
              SELECT FROM pg_catalog.pg_proc p
              WHERE p.oid OPERATOR(pg_catalog.=) COALESCE(ro.root_oid, ed.objid)
                AND (p.proname::pg_catalog.text || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')') OPERATOR(pg_catalog.=) ANY($6::pg_catalog.text[])
            ))
        )
      )
    )
    ORDER BY ns.schema COLLATE pg_catalog."C", COALESCE(id.identity, ed.objid::pg_catalog.text) COLLATE pg_catalog."C"
    `,
    [
      REQUIRED_PUBLIC_EXTENSIONS,
      ROLE_SCHEMAS,
      layout === "pre-move"
        ? LEGACY_APP_RELATIONS
        : ["_prisma_migrations", "sokosumi_network_placement"],
      layout === "pre-move",
      LEGACY_APP_ENUMS,
      LEGACY_APP_FUNCTIONS,
    ],
  );

  for (const ov of overlaps) {
    violations.push({
      source: "boundary",
      schema: ov.schema,
      key: `overlap:${ov.extName}:${ov.identity}`,
      reason: `Application object ${ov.identity} is attached to extension ${quote(ov.extName)}.`,
    });
  }

  // 2. Classify every endpoint of pg_depend, pg_inherits, pg_constraint, pg_trigger,
  // pg_attribute.atttypid, pg_cast, pg_operator, and pg_publication_{rel,namespace}.
  const classifyExpr = (
    classExpr: string,
    oidExpr: string,
    rootClassExpr: string,
    rootOidExpr: string,
    nsExpr: string,
  ): string => `
    CASE
      WHEN ${oidExpr} OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'common'
      WHEN ${oidExpr} OPERATOR(pg_catalog.<) 16384::pg_catalog.oid
        AND COALESCE(${rootOidExpr}, ${oidExpr}) OPERATOR(pg_catalog.<) 16384::pg_catalog.oid THEN 'common'
      WHEN COALESCE(${rootClassExpr}, ${classExpr}) OPERATOR(pg_catalog.=) 'pg_catalog.pg_namespace'::pg_catalog.regclass
        AND ${nsExpr} OPERATOR(pg_catalog.=) ANY(ARRAY['public','pg_catalog','information_schema','pg_toast']::pg_catalog.text[]) THEN 'common'
      WHEN ${nsExpr} OPERATOR(pg_catalog.=) ANY(ARRAY['shared','mainnet','preprod']::pg_catalog.text[]) THEN 'app'
      WHEN EXISTS (
        SELECT FROM ext_direct ed
        WHERE (ed.classid OPERATOR(pg_catalog.=) ${classExpr} AND ed.objid OPERATOR(pg_catalog.=) ${oidExpr})
           OR (ed.classid OPERATOR(pg_catalog.=) COALESCE(${rootClassExpr}, ${classExpr})
               AND ed.objid OPERATOR(pg_catalog.=) COALESCE(${rootOidExpr}, ${oidExpr}))
      ) THEN (
        CASE WHEN EXISTS (
          SELECT FROM ext_direct ed
          WHERE ((ed.classid OPERATOR(pg_catalog.=) ${classExpr} AND ed.objid OPERATOR(pg_catalog.=) ${oidExpr})
              OR (ed.classid OPERATOR(pg_catalog.=) COALESCE(${rootClassExpr}, ${classExpr})
                  AND ed.objid OPERATOR(pg_catalog.=) COALESCE(${rootOidExpr}, ${oidExpr})))
            AND NOT ed.is_required
        ) THEN 'outside' ELSE 'common' END
      )
      WHEN COALESCE(${rootClassExpr}, ${classExpr}) OPERATOR(pg_catalog.=) 'pg_catalog.pg_extension'::pg_catalog.regclass THEN (
        CASE WHEN EXISTS (SELECT FROM req_ext re WHERE re.oid OPERATOR(pg_catalog.=) COALESCE(${rootOidExpr}, ${oidExpr}))
          THEN 'common' ELSE 'outside' END
      )
      WHEN ${nsExpr} OPERATOR(pg_catalog.=) 'public' THEN 'app'
      WHEN ${nsExpr} OPERATOR(pg_catalog.=) 'pg_toast'
        OR ${nsExpr} OPERATOR(pg_catalog.~) '^pg_(temp|toast_temp)_' THEN 'common'
      WHEN ${nsExpr} IS NOT NULL
        AND ${nsExpr} OPERATOR(pg_catalog.<>) ALL(ARRAY['pg_catalog','information_schema']::pg_catalog.text[]) THEN 'outside'
      WHEN COALESCE(${rootOidExpr}, ${oidExpr}) OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid THEN 'outside'
      ELSE 'common'
    END
  `;

  const { rows: edgeRows } = await db.query<{
    edgeKind: string;
    srcSide: string;
    dstSide: string;
    srcSchema: string;
    dstSchema: string;
    srcClass: string;
    srcOid: string;
    srcSub: number;
    dstClass: string;
    dstOid: string;
    dstSub: number;
    srcIdentity: string;
    dstIdentity: string;
  }>(
    `
    ${CLASSIFY_CTE},
    raw_edges(edge_kind, classid, objid, objsubid, refclassid, refobjid, refobjsubid) AS (
      SELECT 'depend:' || d.deptype::pg_catalog.text,
        d.classid, d.objid, d.objsubid, d.refclassid, d.refobjid, d.refobjsubid
      FROM pg_catalog.pg_depend d
      WHERE d.deptype OPERATOR(pg_catalog.<>) 'p'::pg_catalog."char"
        AND (d.objid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          OR d.refobjid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid)

      UNION ALL
      SELECT 'inherits',
        'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, i.inhrelid, 0::pg_catalog.int4,
        'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, i.inhparent, 0::pg_catalog.int4
      FROM pg_catalog.pg_inherits i

      UNION ALL
      SELECT 'foreign_key',
        'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, co.conrelid, 0::pg_catalog.int4,
        'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, co.confrelid, 0::pg_catalog.int4
      FROM pg_catalog.pg_constraint co
      WHERE co.contype OPERATOR(pg_catalog.=) 'f'::pg_catalog."char"
        AND co.conrelid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
        AND co.confrelid OPERATOR(pg_catalog.<>) 0::pg_catalog.oid

      UNION ALL
      SELECT 'trigger_fn',
        'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, tg.tgrelid, 0::pg_catalog.int4,
        'pg_catalog.pg_proc'::pg_catalog.regclass::pg_catalog.oid, tg.tgfoid, 0::pg_catalog.int4
      FROM pg_catalog.pg_trigger tg
      WHERE NOT tg.tgisinternal

      UNION ALL
      SELECT 'column_type',
        'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, a.attrelid, a.attnum::pg_catalog.int4,
        'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid, a.atttypid, 0::pg_catalog.int4
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid OPERATOR(pg_catalog.=) a.attrelid
      WHERE a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped
        AND c.relkind OPERATOR(pg_catalog.<>) 't'::pg_catalog."char"
        AND c.relpersistence OPERATOR(pg_catalog.<>) 't'::pg_catalog."char"
        AND c.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
        AND a.atttypid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

      UNION ALL
      SELECT 'publication_rel',
        'pg_catalog.pg_publication'::pg_catalog.regclass::pg_catalog.oid, pr.prpubid, 0::pg_catalog.int4,
        'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid, pr.prrelid, 0::pg_catalog.int4
      FROM pg_catalog.pg_publication_rel pr

      UNION ALL
      SELECT 'publication_ns',
        'pg_catalog.pg_publication'::pg_catalog.regclass::pg_catalog.oid, pn.pnpubid, 0::pg_catalog.int4,
        'pg_catalog.pg_namespace'::pg_catalog.regclass::pg_catalog.oid, pn.pnnspid, 0::pg_catalog.int4
      FROM pg_catalog.pg_publication_namespace pn
    ),
    classified AS (
      SELECT e.edge_kind,
        e.classid, e.objid, e.objsubid,
        e.refclassid, e.refobjid, e.refobjsubid,
        COALESCE(srns.schema, sns.schema) AS src_schema,
        COALESCE(drns.schema, dns.schema) AS dst_schema,
        (${classifyExpr("e.classid", "e.objid", "sro.root_class", "sro.root_oid", "COALESCE(srns.schema, sns.schema)")}) AS src_side,
        (${classifyExpr("e.refclassid", "e.refobjid", "dro.root_class", "dro.root_oid", "COALESCE(drns.schema, dns.schema)")}) AS dst_side
      FROM raw_edges e
      LEFT JOIN root_owner sro ON sro.classid OPERATOR(pg_catalog.=) e.classid AND sro.objid OPERATOR(pg_catalog.=) e.objid
      LEFT JOIN obj_ns sns ON sns.classid OPERATOR(pg_catalog.=) e.classid AND sns.objid OPERATOR(pg_catalog.=) e.objid
      LEFT JOIN obj_ns srns ON srns.classid OPERATOR(pg_catalog.=) sro.root_class AND srns.objid OPERATOR(pg_catalog.=) sro.root_oid
      LEFT JOIN root_owner dro ON dro.classid OPERATOR(pg_catalog.=) e.refclassid AND dro.objid OPERATOR(pg_catalog.=) e.refobjid
      LEFT JOIN obj_ns dns ON dns.classid OPERATOR(pg_catalog.=) e.refclassid AND dns.objid OPERATOR(pg_catalog.=) e.refobjid
      LEFT JOIN obj_ns drns ON drns.classid OPERATOR(pg_catalog.=) dro.root_class AND drns.objid OPERATOR(pg_catalog.=) dro.root_oid
    )
    SELECT c.edge_kind AS "edgeKind",
      c.src_side AS "srcSide",
      c.dst_side AS "dstSide",
      COALESCE(c.src_schema, '') AS "srcSchema",
      COALESCE(c.dst_schema, '') AS "dstSchema",
      sc.relname::pg_catalog.text AS "srcClass",
      c.objid::pg_catalog.text AS "srcOid",
      c.objsubid::pg_catalog.int4 AS "srcSub",
      dc.relname::pg_catalog.text AS "dstClass",
      c.refobjid::pg_catalog.text AS "dstOid",
      c.refobjsubid::pg_catalog.int4 AS "dstSub",
      COALESCE(sid.identity, c.objid::pg_catalog.text) AS "srcIdentity",
      COALESCE(did.identity, c.refobjid::pg_catalog.text) AS "dstIdentity"
    FROM classified c
    JOIN pg_catalog.pg_class sc ON sc.oid OPERATOR(pg_catalog.=) c.classid
    JOIN pg_catalog.pg_class dc ON dc.oid OPERATOR(pg_catalog.=) c.refclassid
    LEFT JOIN LATERAL pg_catalog.pg_identify_object(c.classid, c.objid, c.objsubid) sid ON true
    LEFT JOIN LATERAL pg_catalog.pg_identify_object(c.refclassid, c.refobjid, c.refobjsubid) did ON true
    WHERE (c.src_side OPERATOR(pg_catalog.=) 'outside' AND c.dst_side OPERATOR(pg_catalog.=) 'outside')
       OR (c.src_side OPERATOR(pg_catalog.=) 'outside' AND c.dst_side OPERATOR(pg_catalog.=) 'app')
       OR (c.src_side OPERATOR(pg_catalog.=) 'app' AND c.dst_side OPERATOR(pg_catalog.=) 'outside')
       OR (c.edge_kind OPERATOR(pg_catalog.=) 'publication_ns' AND c.dst_schema OPERATOR(pg_catalog.=) 'public')
    `,
    [REQUIRED_PUBLIC_EXTENSIONS],
  );

  const records: CanonicalValue[] = [];
  for (const e of edgeRows) {
    if (
      (e.srcSide === "outside" && e.dstSide === "app") ||
      (e.srcSide === "app" && e.dstSide === "outside") ||
      (e.edgeKind === "publication_ns" && e.dstSchema === "public")
    ) {
      const appSchema =
        e.srcSide === "app" ? e.srcSchema || "public" : e.dstSchema || "public";
      violations.push({
        source: "boundary",
        schema: appSchema,
        key: `crossing:${e.edgeKind}:${e.srcIdentity}->${e.dstIdentity}`,
        reason: `Crossing edge (${e.edgeKind}) between ${e.srcIdentity} and ${e.dstIdentity}.`,
      });
    } else {
      records.push([
        "outside_edge",
        e.edgeKind,
        e.srcClass,
        e.srcOid,
        e.srcSub,
        e.srcIdentity,
        e.dstClass,
        e.dstOid,
        e.dstSub,
        e.dstIdentity,
      ]);
    }
  }

  return { records, violations };
}

async function readAccessAndLoginResolutionSection(db: Client): Promise<{
  records: CanonicalValue[];
  defaultAclItems: DefaultAclItem[];
  violations: OutsideGateViolation[];
}> {
  const records: CanonicalValue[] = [];
  const defaultAclItems: DefaultAclItem[] = [];
  const violations: OutsideGateViolation[] = [];

  // 1. Every tuple in pg_default_acl including namespace 0 (global), empty {} vs absent,
  // creator, grantor, grantee incl. 0/PUBLIC, privilege, and grant option.
  const { rows: defaultAcls } = await db.query<{
    oid: string;
    isGlobal: boolean;
    schema: string;
    creator: string;
    objtype: string;
    empty: boolean;
    grantor: string | null;
    grantee: string | null;
    privilege: string | null;
    grantable: boolean | null;
  }>(`
    SELECT a.oid::pg_catalog.text AS oid,
      (a.defaclnamespace OPERATOR(pg_catalog.=) 0::pg_catalog.oid) AS "isGlobal",
      COALESCE(n.nspname::pg_catalog.text, '') AS schema,
      pg_catalog.pg_get_userbyid(a.defaclrole) AS creator,
      a.defaclobjtype::pg_catalog.text AS objtype,
      (pg_catalog.cardinality(a.defaclacl) OPERATOR(pg_catalog.=) 0) AS empty,
      CASE WHEN x.grantor IS NULL THEN NULL ELSE pg_catalog.pg_get_userbyid(x.grantor) END AS grantor,
      CASE
        WHEN x.grantee IS NULL THEN NULL
        WHEN x.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'PUBLIC'
        ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantee)
      END AS grantee,
      x.privilege_type AS privilege,
      x.is_grantable AS grantable
    FROM pg_catalog.pg_default_acl a
    LEFT JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) a.defaclnamespace
    LEFT JOIN LATERAL pg_catalog.aclexplode(
      CASE
        WHEN pg_catalog.cardinality(a.defaclacl) OPERATOR(pg_catalog.>) 0
        THEN a.defaclacl
        ELSE NULL
      END
    ) x ON true
    ORDER BY a.defaclnamespace,
      pg_catalog.pg_get_userbyid(a.defaclrole) COLLATE pg_catalog."C",
      a.defaclobjtype,
      (CASE WHEN x.grantor IS NULL THEN NULL ELSE pg_catalog.pg_get_userbyid(x.grantor) END) COLLATE pg_catalog."C" NULLS FIRST,
      (CASE
        WHEN x.grantee IS NULL THEN NULL
        WHEN x.grantee OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'PUBLIC'
        ELSE 'role:' || pg_catalog.pg_get_userbyid(x.grantee)
      END) COLLATE pg_catalog."C" NULLS FIRST,
      x.privilege_type COLLATE pg_catalog."C" NULLS FIRST
  `);

  for (const row of defaultAcls) {
    const scope = row.isGlobal ? "global" : "schema";
    records.push([
      "default_acl",
      row.oid,
      scope,
      row.schema,
      row.creator,
      row.objtype,
      row.empty,
      row.grantor,
      row.grantee,
      row.privilege,
      row.grantable,
    ]);
    defaultAclItems.push({
      scope,
      schema: row.schema,
      creator: row.creator,
      objtype: row.objtype,
      empty: row.empty,
      grantor: row.grantor,
      grantee: row.grantee,
      privilege: row.privilege,
      grantable: row.grantable,
    });
  }

  // 2. Role attributes, recursive pg_auth_members (inherit/set/admin), and pg_db_role_setting
  // applicable to this database or cluster roles.
  const { rows: roleRows } = await db.query<{ item: CanonicalValue }>(`
    WITH db AS MATERIALIZED (
      SELECT oid FROM pg_catalog.pg_database
      WHERE datname OPERATOR(pg_catalog.=) pg_catalog.current_database()
    )
    SELECT item FROM (
      SELECT pg_catalog.jsonb_build_array(
        'role', r.rolname::pg_catalog.text,
        r.rolsuper, r.rolinherit, r.rolcreaterole, r.rolcreatedb,
        r.rolcanlogin, r.rolreplication, r.rolbypassrls
      ) AS item
      FROM pg_catalog.pg_roles r
      WHERE r.rolname::pg_catalog.text OPERATOR(pg_catalog.!~) '^pg_'

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'role_member',
        pg_catalog.pg_get_userbyid(m.roleid),
        pg_catalog.pg_get_userbyid(m.member),
        pg_catalog.pg_get_userbyid(m.grantor),
        m.admin_option, m.inherit_option, m.set_option
      )
      FROM pg_catalog.pg_auth_members m
      WHERE pg_catalog.pg_get_userbyid(m.roleid)::pg_catalog.text OPERATOR(pg_catalog.!~) '^pg_'
         OR pg_catalog.pg_get_userbyid(m.member)::pg_catalog.text OPERATOR(pg_catalog.!~) '^pg_'

      UNION ALL
      SELECT pg_catalog.jsonb_build_array(
        'db_role_setting',
        (s.setdatabase OPERATOR(pg_catalog.<>) 0::pg_catalog.oid),
        CASE WHEN s.setrole OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN ''
          ELSE pg_catalog.pg_get_userbyid(s.setrole) END,
        pg_catalog.split_part(cfg.setting, '=', 1),
        CASE
          WHEN pg_catalog.lower(pg_catalog.split_part(cfg.setting, '=', 1)) OPERATOR(pg_catalog.=) 'search_path'
            THEN pg_catalog.substr(cfg.setting, pg_catalog.strpos(cfg.setting, '=') + 1)
          ELSE pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(cfg.setting, 'UTF8')), 'hex')
        END
      )
      FROM pg_catalog.pg_db_role_setting s
      CROSS JOIN db
      CROSS JOIN LATERAL pg_catalog.unnest(s.setconfig) AS cfg(setting)
      WHERE s.setdatabase OPERATOR(pg_catalog.=) ANY(ARRAY[0::pg_catalog.oid, db.oid])
    ) items
  `);
  records.push(...roleRows.map((r) => r.item));

  // 3. Login search_path shadowing and required release identity resolution for EVERY
  // runtime/deploy login role without requiring superuser SET ROLE.
  const { rows: logins } = await db.query<{
    oid: string;
    name: string;
    configuredPath: string;
  }>(`
    WITH db AS MATERIALIZED (
      SELECT oid FROM pg_catalog.pg_database
      WHERE datname OPERATOR(pg_catalog.=) pg_catalog.current_database()
    ),
    default_path AS MATERIALIZED (
      SELECT COALESCE(
        (SELECT boot_val FROM pg_catalog.pg_settings
         WHERE name OPERATOR(pg_catalog.=) 'search_path'
         LIMIT 1),
        '"$user", public'
      ) AS path
    )
    SELECT r.oid::pg_catalog.text AS oid,
      r.rolname::pg_catalog.text AS name,
      COALESCE(
        (SELECT pg_catalog.substr(cfg.setting, pg_catalog.strpos(cfg.setting, '=') + 1)
         FROM pg_catalog.pg_db_role_setting s
         CROSS JOIN LATERAL pg_catalog.unnest(s.setconfig) AS cfg(setting)
         WHERE s.setdatabase OPERATOR(pg_catalog.=) ANY(ARRAY[0::pg_catalog.oid, db.oid])
           AND s.setrole OPERATOR(pg_catalog.=) ANY(ARRAY[0::pg_catalog.oid, r.oid])
           AND pg_catalog.lower(pg_catalog.split_part(cfg.setting, '=', 1)) OPERATOR(pg_catalog.=) 'search_path'
         ORDER BY
           (s.setdatabase OPERATOR(pg_catalog.<>) 0::pg_catalog.oid AND s.setrole OPERATOR(pg_catalog.<>) 0::pg_catalog.oid) DESC,
           (s.setrole OPERATOR(pg_catalog.<>) 0::pg_catalog.oid) DESC,
           (s.setdatabase OPERATOR(pg_catalog.<>) 0::pg_catalog.oid) DESC
         LIMIT 1),
        (SELECT path FROM default_path)
      ) AS "configuredPath"
    FROM pg_catalog.pg_roles r
    CROSS JOIN db
    WHERE r.rolname::pg_catalog.text OPERATOR(pg_catalog.!~) '^pg_'
      AND (
        (r.rolcanlogin AND pg_catalog.has_database_privilege(r.oid, db.oid, 'CONNECT'))
        OR r.rolname OPERATOR(pg_catalog.=) current_user
        OR r.rolname OPERATOR(pg_catalog.=) session_user
      )
    ORDER BY r.rolname COLLATE pg_catalog."C"
  `);

  const { rows: allNamespaces } = await db.query<{
    oid: string;
    name: string;
  }>(`
    SELECT oid::pg_catalog.text AS oid, nspname::pg_catalog.text AS name
    FROM pg_catalog.pg_namespace
    WHERE nspname OPERATOR(pg_catalog.<>) 'pg_toast'::pg_catalog.name
      AND nspname::pg_catalog.text OPERATOR(pg_catalog.!~) '^pg_(temp|toast_temp)_'
  `);
  const namespaceByName = new Map(allNamespaces.map((n) => [n.name, n.oid]));
  const allowedAheadOfPublic = new Set<string>([
    "pg_catalog",
    "public",
    ...ROLE_SCHEMAS,
  ]);

  for (const login of logins) {
    const rawTokens = parseSearchPathEntries(login.configuredPath);
    let sawPublic = false;
    const expandedNames: string[] = [];
    for (const token of rawTokens) {
      const expanded = token === "$user" ? login.name : token;
      if (expanded === "public") sawPublic = true;
      if (
        !sawPublic &&
        token === "$user" &&
        !allowedAheadOfPublic.has(expanded) &&
        namespaceByName.has(expanded)
      ) {
        violations.push({
          source: "boundary",
          schema: expanded,
          key: `login_shadow:$user:${expanded}`,
          reason: `Outside schema ${quote(expanded)} occupies a login "$user" slot ahead of public.`,
        });
      }
      expandedNames.push(expanded);
    }

    // Build effective lookup order: implicit pg_catalog first if not explicitly listed,
    // keeping only existing schemas on which this login has USAGE privilege.
    const candidateOrder = expandedNames.includes("pg_catalog")
      ? expandedNames
      : ["pg_catalog", ...expandedNames];
    const uniqueSchemas = [...new Set(candidateOrder)].filter((name) =>
      namespaceByName.has(name),
    );

    const { rows: usageRows } = uniqueSchemas.length
      ? await db.query<{ name: string; allowed: boolean }>(
          `SELECT n.nspname::pg_catalog.text AS name,
             pg_catalog.has_schema_privilege($1::pg_catalog.oid, n.oid, 'USAGE') AS allowed
           FROM pg_catalog.pg_namespace n
           WHERE n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($2::pg_catalog.text[])`,
          [login.oid, uniqueSchemas],
        )
      : { rows: [] };
    const usable = new Set(
      usageRows.filter((u) => u.allowed).map((u) => u.name),
    );
    const effectiveSchemas = uniqueSchemas.filter((s) => usable.has(s));

    records.push(["login_effective_path", login.name, effectiveSchemas]);

    const {
      rows: [resolved],
    } = await db.query<{
      vectorOk: boolean;
      unaccentOk: boolean;
      wordSimOk: boolean;
      trgmOpOk: boolean;
      cosineOpOk: boolean;
    }>(
      `
      WITH path AS MATERIALIZED (
        SELECT s.name, s.ord, n.oid AS nspoid
        FROM pg_catalog.unnest($2::pg_catalog.text[]) WITH ORDINALITY AS s(name, ord)
        JOIN pg_catalog.pg_namespace n ON n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) s.name
      ),
      vec_candidates AS MATERIALIZED (
        SELECT p.ord, p.name AS schema, t.oid,
          t.typtype, t.typisdefined, t.typmodin,
          EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) t.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
              AND e.extname OPERATOR(pg_catalog.=) 'vector'::pg_catalog.name
          ) AS is_member,
          pg_catalog.has_type_privilege($1::pg_catalog.oid, t.oid, 'USAGE') AS has_priv
        FROM path p
        JOIN pg_catalog.pg_type t ON t.typnamespace OPERATOR(pg_catalog.=) p.nspoid
        WHERE t.typname OPERATOR(pg_catalog.=) 'vector'::pg_catalog.name
        ORDER BY p.ord
      ),
      first_vec AS MATERIALIZED (
        SELECT * FROM vec_candidates LIMIT 1
      ),
      unaccent_candidates AS MATERIALIZED (
        SELECT p.ord, p.name AS schema, pr.oid, pr.pronargs,
          (pr.proargtypes[0] OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype) AS exact_sig,
          (pr.prorettype OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype) AS exact_ret,
          EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) pr.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
              AND e.extname OPERATOR(pg_catalog.=) 'unaccent'::pg_catalog.name
          ) AS is_member,
          pg_catalog.has_function_privilege($1::pg_catalog.oid, pr.oid, 'EXECUTE') AS has_priv
        FROM path p
        JOIN pg_catalog.pg_proc pr ON pr.pronamespace OPERATOR(pg_catalog.=) p.nspoid
        WHERE pr.proname OPERATOR(pg_catalog.=) 'unaccent'::pg_catalog.name
          AND pr.pronargs OPERATOR(pg_catalog.=) 1
        ORDER BY p.ord
      ),
      word_sim_candidates AS MATERIALIZED (
        SELECT p.ord, p.name AS schema, pr.oid,
          (pr.proargtypes[0] OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype
            AND pr.proargtypes[1] OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype) AS exact_sig,
          (pr.prorettype OPERATOR(pg_catalog.=) 'pg_catalog.float4'::pg_catalog.regtype) AS exact_ret,
          EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) pr.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
              AND e.extname OPERATOR(pg_catalog.=) 'pg_trgm'::pg_catalog.name
          ) AS is_member,
          pg_catalog.has_function_privilege($1::pg_catalog.oid, pr.oid, 'EXECUTE') AS has_priv
        FROM path p
        JOIN pg_catalog.pg_proc pr ON pr.pronamespace OPERATOR(pg_catalog.=) p.nspoid
        WHERE pr.proname OPERATOR(pg_catalog.=) 'word_similarity'::pg_catalog.name
          AND pr.pronargs OPERATOR(pg_catalog.=) 2
        ORDER BY p.ord
      ),
      trgm_op_candidates AS MATERIALIZED (
        SELECT p.ord, p.name AS schema, op.oid,
          (op.oprleft OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype
            AND op.oprright OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype
            AND op.oprresult OPERATOR(pg_catalog.=) 'pg_catalog.bool'::pg_catalog.regtype) AS exact_sig,
          EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) op.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
              AND e.extname OPERATOR(pg_catalog.=) 'pg_trgm'::pg_catalog.name
          ) AS is_member,
          pg_catalog.has_function_privilege($1::pg_catalog.oid, op.oprcode, 'EXECUTE') AS has_priv
        FROM path p
        JOIN pg_catalog.pg_operator op ON op.oprnamespace OPERATOR(pg_catalog.=) p.nspoid
        WHERE op.oprname OPERATOR(pg_catalog.=) '<%'::pg_catalog.name
        ORDER BY p.ord
      ),
      cosine_op_candidates AS MATERIALIZED (
        SELECT p.ord, p.name AS schema, op.oid,
          EXISTS (
            SELECT FROM first_vec fv
            WHERE op.oprleft OPERATOR(pg_catalog.=) fv.oid
              AND op.oprright OPERATOR(pg_catalog.=) fv.oid
              AND op.oprresult OPERATOR(pg_catalog.=) 'pg_catalog.float8'::pg_catalog.regtype
          ) AS exact_sig,
          EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_extension e ON e.oid OPERATOR(pg_catalog.=) d.refobjid
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) op.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
              AND e.extname OPERATOR(pg_catalog.=) 'vector'::pg_catalog.name
          ) AS is_member,
          pg_catalog.has_function_privilege($1::pg_catalog.oid, op.oprcode, 'EXECUTE') AS has_priv
        FROM path p
        JOIN pg_catalog.pg_operator op ON op.oprnamespace OPERATOR(pg_catalog.=) p.nspoid
        WHERE op.oprname OPERATOR(pg_catalog.=) '<=>'::pg_catalog.name
        ORDER BY p.ord
      )
      SELECT
        EXISTS (
          SELECT FROM first_vec fv
          WHERE fv.schema OPERATOR(pg_catalog.=) 'public'
            AND fv.typtype OPERATOR(pg_catalog.=) 'b'::pg_catalog."char"
            AND fv.typisdefined
            AND fv.typmodin OPERATOR(pg_catalog.<>) 0::pg_catalog.oid
            AND fv.is_member AND fv.has_priv
        ) AS "vectorOk",
        (
          EXISTS (
            SELECT FROM unaccent_candidates u
            WHERE u.schema OPERATOR(pg_catalog.=) 'public'
              AND u.exact_sig AND u.exact_ret AND u.is_member AND u.has_priv
          )
          AND NOT EXISTS (
            SELECT FROM unaccent_candidates u
            WHERE u.ord OPERATOR(pg_catalog.<) (
              SELECT MIN(u2.ord) FROM unaccent_candidates u2 WHERE u2.schema OPERATOR(pg_catalog.=) 'public'
            )
          )
          AND (SELECT pg_catalog.count(*) FROM unaccent_candidates u WHERE u.schema OPERATOR(pg_catalog.=) 'public') OPERATOR(pg_catalog.=) 1
        ) AS "unaccentOk",
        (
          EXISTS (
            SELECT FROM word_sim_candidates w
            WHERE w.schema OPERATOR(pg_catalog.=) 'public'
              AND w.exact_sig AND w.exact_ret AND w.is_member AND w.has_priv
          )
          AND NOT EXISTS (
            SELECT FROM word_sim_candidates w
            WHERE w.ord OPERATOR(pg_catalog.<) (
              SELECT MIN(w2.ord) FROM word_sim_candidates w2 WHERE w2.schema OPERATOR(pg_catalog.=) 'public'
            )
          )
          AND (SELECT pg_catalog.count(*) FROM word_sim_candidates w WHERE w.schema OPERATOR(pg_catalog.=) 'public') OPERATOR(pg_catalog.=) 1
        ) AS "wordSimOk",
        (
          EXISTS (
            SELECT FROM trgm_op_candidates t
            WHERE t.schema OPERATOR(pg_catalog.=) 'public'
              AND t.exact_sig AND t.is_member AND t.has_priv
          )
          AND NOT EXISTS (
            SELECT FROM trgm_op_candidates t
            WHERE t.ord OPERATOR(pg_catalog.<) (
              SELECT MIN(t2.ord) FROM trgm_op_candidates t2 WHERE t2.schema OPERATOR(pg_catalog.=) 'public'
            )
          )
        ) AS "trgmOpOk",
        (
          EXISTS (
            SELECT FROM cosine_op_candidates c
            WHERE c.schema OPERATOR(pg_catalog.=) 'public'
              AND c.exact_sig AND c.is_member AND c.has_priv
          )
          AND NOT EXISTS (
            SELECT FROM cosine_op_candidates c
            WHERE c.ord OPERATOR(pg_catalog.<) (
              SELECT MIN(c2.ord) FROM cosine_op_candidates c2 WHERE c2.schema OPERATOR(pg_catalog.=) 'public'
            )
          )
        ) AS "cosineOpOk"
      `,
      [login.oid, effectiveSchemas],
    );

    for (const [ok, name] of [
      [resolved?.vectorOk, "public.vector"],
      [resolved?.unaccentOk, "public.unaccent(text)"],
      [resolved?.wordSimOk, "public.word_similarity(text,text)"],
      [resolved?.trgmOpOk, "public.<%(text,text)"],
      [resolved?.cosineOpOk, "public.<=>(vector,vector)"],
    ] as const) {
      if (!ok) {
        violations.push({
          source: "boundary",
          schema: "public",
          key: `login_resolution:${name}`,
          reason: `Required release member ${name} is unresolved, shadowed, or inaccessible along a login effective path.`,
        });
      }
    }
  }

  // 4. Execute read-only synthetic behavior probes for unaccent, word_similarity/<%,
  // vector(768) typmod enforcement (including wrong-dimension rejection), vector_dims,
  // and cosine distance (orthogonal = 1, identical nonzero = 0).
  await db.query("SAVEPOINT outside_synthetic_probe");
  try {
    await db.query("SET LOCAL search_path = public, pg_catalog");
    const zeros765 = ",0".repeat(765);
    const vecA = `[1,0,0${zeros765}]`;
    const vecB = `[0,1,0${zeros765}]`;
    const {
      rows: [probe],
    } = await db.query<{
      unaccented: string;
      wordSim: number;
      trgmMatch: boolean;
      dims: number;
      orthoDist: number;
      sameDist: number;
    }>(
      `SELECT
         unaccent('Café') AS unaccented,
         word_similarity('sokosumi', 'sokosumi_network')::pg_catalog.float8 AS "wordSim",
         ('sokosumi' <% 'sokosumi_network') AS "trgmMatch",
         vector_dims($1::vector(768)) AS dims,
         ($1::vector(768) <=> $2::vector(768))::pg_catalog.float8 AS "orthoDist",
         ($1::vector(768) <=> $1::vector(768))::pg_catalog.float8 AS "sameDist"`,
      [vecA, vecB],
    );
    if (
      probe?.unaccented !== "Cafe" ||
      !(probe.wordSim > 0.5) ||
      probe.trgmMatch !== true ||
      probe.dims !== 768 ||
      Math.abs(probe.orthoDist - 1) > 1e-6 ||
      Math.abs(probe.sameDist) > 1e-6
    ) {
      violations.push({
        source: "boundary",
        schema: "public",
        key: "synthetic_probe:required_extensions",
        reason:
          "Synthetic required-extension behavior probe returned unexpected output.",
      });
    }
  } catch {
    violations.push({
      source: "boundary",
      schema: "public",
      key: "synthetic_probe:required_extensions",
      reason: "Synthetic required-extension behavior probe failed.",
    });
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT outside_synthetic_probe");
    await db.query("RELEASE SAVEPOINT outside_synthetic_probe");
  }

  // Wrong-dimension rejection probe for vector(768).
  let rejectedWrongDim = false;
  await db.query("SAVEPOINT outside_vector_typmod_probe");
  try {
    await db.query("SELECT '[1,2,3]'::public.vector(768)");
  } catch {
    rejectedWrongDim = true;
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT outside_vector_typmod_probe");
    await db.query("RELEASE SAVEPOINT outside_vector_typmod_probe");
  }
  if (!rejectedWrongDim) {
    violations.push({
      source: "boundary",
      schema: "public",
      key: "synthetic_probe:vector_typmod",
      reason: "public.vector(768) failed to reject wrong-dimension input.",
    });
  }

  return { records, defaultAclItems, violations };
}

export async function readOutsideSurface(
  db: Client,
  options: ReadOutsideSurfaceOptions,
): Promise<OutsideSurfaceReadResult> {
  if (db.getTransactionStatus() !== "T") {
    throw new RehearsalError("Outside surface reads require a transaction.");
  }

  const {
    rows: [prior],
  } = await db.query<{
    versionNum: string;
    path: string;
    quoting: string;
    rowSecurity: string;
  }>(`
    SELECT pg_catalog.current_setting('server_version_num') AS "versionNum",
      pg_catalog.current_setting('search_path') AS path,
      pg_catalog.current_setting('quote_all_identifiers') AS quoting,
      pg_catalog.current_setting('row_security') AS "rowSecurity"
  `);

  const major = Math.floor(Number(prior.versionNum) / 10000);
  if (major !== 17) {
    throw new RehearsalError(
      `Outside surface format ${OUTSIDE_SURFACE_FORMAT} requires PostgreSQL 17 (found ${String(major)}).`,
    );
  }

  try {
    await db.query(
      `SELECT pg_catalog.set_config('search_path', 'pg_catalog', true),
              pg_catalog.set_config('quote_all_identifiers', 'on', true),
              pg_catalog.set_config('row_security', 'off', true)`,
    );

    await checkCatalogCompleteness(db);

    const hooks = await readHooksAndSubscriptions(db);
    const namespacesRecords = await readNamespacesSection(db);
    const extensions = await readExtensionsSection(db);
    const dbWide = await readDatabaseWideSection(db, hooks.records);
    const edges = await readEdgesAndOverlapSection(db, options.layout);
    const access = await readAccessAndLoginResolutionSection(db);

    for (const req of REQUIRED_PUBLIC_EXTENSIONS) {
      const found = extensions.requiredExtensions[req];
      if (!found || found.schema !== "public") {
        extensions.violations.push({
          source: "boundary",
          schema: found?.schema ?? "public",
          key: `required_extension:${req}`,
          reason: `Required extension ${quote(req)} must be installed in schema "public".`,
        });
      }
    }

    const sections: OutsideSectionSummary[] = [
      summarizeSection("namespaces", namespacesRecords),
      summarizeSection("extensions", extensions.records),
      summarizeSection("database_wide", dbWide.records),
      summarizeSection("edges", edges.records),
      summarizeSection("access", access.records),
    ];

    const violations = [
      ...hooks.violations,
      ...extensions.violations,
      ...dbWide.violations,
      ...edges.violations,
      ...access.violations,
    ];

    if (options.mode !== "collect" && violations.length > 0) {
      throw new RehearsalError(violations[0].reason);
    }

    return {
      witness: {
        format: OUTSIDE_SURFACE_FORMAT,
        root: computeOutsideRoot(sections),
      },
      sections,
      projection: {
        additionalPublicExtensions: extensions.additionalPublicExtensions,
        additionalPublicRelations: extensions.additionalPublicRelations,
        additionalPublicTriggers: extensions.additionalPublicTriggers,
        defaultAclItems: access.defaultAclItems,
        requiredExtensions: extensions.requiredExtensions,
      },
      violations,
    };
  } catch (error) {
    if (error instanceof RehearsalError) throw error;
    throw new RehearsalError(`Outside surface read: ${sqlState(error)}.`);
  } finally {
    await db
      .query(
        `SELECT pg_catalog.set_config('search_path', $1, true),
                pg_catalog.set_config('quote_all_identifiers', $2, true),
                pg_catalog.set_config('row_security', $3, true)`,
        [prior.path, prior.quoting, prior.rowSecurity],
      )
      .catch(() => {});
  }
}

export interface ArchiveCatalogAddress {
  classOid: string;
  objOid: string;
  kind: string;
  schema: string;
  logicalKey: string;
  partition: "release" | "outside" | "excluded";
  isPublicSchemaDefaultAcl: boolean;
  columnTags: Record<string, string>;
}

export interface DanglingAclCandidate {
  namespace: string;
  desc: "ACL" | "COMMENT";
  tag: string;
  logicalKey: string;
  partition: "release" | "outside";
}

export interface PublicArchiveCatalog {
  databaseOid: string;
  databaseName: string;
  dbOwnerName: string;
  publicNamespaceOid: string | null;
  requiredExtensionOids: Record<string, string>;
  objectsByAddress: Record<string, ArchiveCatalogAddress>;
  danglingCandidates: DanglingAclCandidate[];
}

export async function readPublicArchiveCatalog(
  db: Client,
  options?: { allowPlacementRecord?: boolean },
): Promise<PublicArchiveCatalog> {
  if (db.getTransactionStatus() !== "T") {
    throw new RehearsalError(
      "Archive catalog snapshot requires an open transaction.",
    );
  }
  const allowPlacementRecord = options?.allowPlacementRecord === true;
  const excludedPublicTables = allowPlacementRecord
    ? ["_prisma_migrations", "sokosumi_network_placement"]
    : ["_prisma_migrations"];

  const {
    rows: [prior],
  } = await db.query<{
    path: string;
    quoting: string;
    rowSecurity: string;
  }>(`
    SELECT pg_catalog.current_setting('search_path') AS path,
      pg_catalog.current_setting('quote_all_identifiers') AS quoting,
      pg_catalog.current_setting('row_security') AS "rowSecurity"
  `);

  try {
    // Match pg_dump's session settings (pg_catalog search_path, quote_all_identifiers = off)
    // so quote_ident and pg_get_function_identity_arguments match pg_dump tags verbatim.
    await db.query(
      `SELECT pg_catalog.set_config('search_path', 'pg_catalog', true),
              pg_catalog.set_config('quote_all_identifiers', 'off', true),
              pg_catalog.set_config('row_security', 'off', true)`,
    );

    const {
      rows: [meta],
    } = await db.query<{
      databaseOid: string;
      databaseName: string;
      dbOwnerName: string;
      publicNamespaceOid: string | null;
    }>(`
      SELECT d.oid::pg_catalog.text AS "databaseOid",
        d.datname::pg_catalog.text AS "databaseName",
        pg_catalog.pg_get_userbyid(d.datdba) AS "dbOwnerName",
        (SELECT n.oid::pg_catalog.text FROM pg_catalog.pg_namespace n
         WHERE n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name) AS "publicNamespaceOid"
      FROM pg_catalog.pg_database d
      WHERE d.datname OPERATOR(pg_catalog.=) pg_catalog.current_database()
    `);

    const { rows: reqExtRows } = await db.query<{ name: string; oid: string }>(
      `
      SELECT e.extname::pg_catalog.text AS name, e.oid::pg_catalog.text AS oid
      FROM pg_catalog.pg_extension e
      JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) e.extnamespace
      WHERE n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name
        AND e.extname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($1::pg_catalog.text[])
      `,
      [REQUIRED_PUBLIC_EXTENSIONS],
    );
    const requiredExtensionOids = Object.fromEntries(
      reqExtRows.map((r) => [r.name, r.oid]),
    );

    const { rows: addrRows } = await db.query<{
      classOid: string;
      objOid: string;
      kind: string;
      schema: string;
      logicalKey: string;
      partition: "release" | "outside" | "excluded";
      isPublicSchemaDefaultAcl: boolean;
      columnTags: Record<string, string> | null;
    }>(
      `
      ${CLASSIFY_CTE},
      excluded_rels AS MATERIALIZED (
        SELECT c.oid
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
        WHERE (n.nspname OPERATOR(pg_catalog.=) ANY(ARRAY['shared','mainnet','preprod']::pg_catalog.name[])
            AND c.relname OPERATOR(pg_catalog.=) '_prisma_migrations'::pg_catalog.name)
           OR (n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name
            AND c.relname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($2::pg_catalog.text[]))
      ),
      all_objs AS (
        SELECT 'pg_catalog.pg_namespace'::pg_catalog.regclass::pg_catalog.oid AS classid,
          n.oid AS objid, 'SCHEMA'::pg_catalog.text AS kind, n.nspname::pg_catalog.text AS schema,
          'SCHEMA:' || n.nspname::pg_catalog.text AS logical_key,
          CASE WHEN n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($3::pg_catalog.text[]) THEN 'release' ELSE 'outside' END AS partition,
          false AS is_pub_defacl, NULL::pg_catalog.jsonb AS col_tags
        FROM pg_catalog.pg_namespace n
        WHERE n.nspname OPERATOR(pg_catalog.<>) 'pg_toast'::pg_catalog.name
          AND n.nspname::pg_catalog.text OPERATOR(pg_catalog.!~) '^pg_(temp|toast_temp)_'

        UNION ALL
        SELECT 'pg_catalog.pg_extension'::pg_catalog.regclass::pg_catalog.oid,
          e.oid, 'EXTENSION', n.nspname::pg_catalog.text,
          'EXTENSION:' || n.nspname::pg_catalog.text || ':' || e.extname::pg_catalog.text,
          CASE WHEN EXISTS (SELECT FROM req_ext r WHERE r.oid OPERATOR(pg_catalog.=) e.oid) THEN 'release' ELSE 'outside' END,
          false, NULL
        FROM pg_catalog.pg_extension e
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) e.extnamespace

        UNION ALL
        SELECT 'pg_catalog.pg_class'::pg_catalog.regclass::pg_catalog.oid,
          c.oid,
          CASE c.relkind
            WHEN 'r' THEN 'TABLE' WHEN 'p' THEN 'TABLE' WHEN 'v' THEN 'VIEW'
            WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE'
            WHEN 'i' THEN 'INDEX' WHEN 'I' THEN 'INDEX' WHEN 'f' THEN 'FOREIGN TABLE'
            ELSE 'RELATION' END,
          n.nspname::pg_catalog.text,
          'CLASS:' || c.relkind::pg_catalog.text || ':' || n.nspname::pg_catalog.text || '.' || c.relname::pg_catalog.text,
          CASE
            WHEN c.oid IN (SELECT oid FROM excluded_rels)
              OR COALESCE(ro.root_oid, 0::pg_catalog.oid) IN (SELECT oid FROM excluded_rels) THEN 'excluded'
            WHEN EXISTS (
              SELECT FROM ext_direct ed
              WHERE (ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass AND ed.objid OPERATOR(pg_catalog.=) c.oid)
                 OR (ed.classid OPERATOR(pg_catalog.=) ro.root_class AND ed.objid OPERATOR(pg_catalog.=) ro.root_oid)
            ) THEN (
              CASE WHEN EXISTS (
                SELECT FROM ext_direct ed
                WHERE ((ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass AND ed.objid OPERATOR(pg_catalog.=) c.oid)
                    OR (ed.classid OPERATOR(pg_catalog.=) ro.root_class AND ed.objid OPERATOR(pg_catalog.=) ro.root_oid))
                  AND NOT ed.is_required
              ) THEN 'outside' ELSE 'release' END
            )
            WHEN n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($3::pg_catalog.text[]) THEN 'release'
            ELSE 'outside'
          END,
          false,
          (SELECT pg_catalog.jsonb_object_agg(
            'COLUMN ' || pg_catalog.quote_ident(c.relname::pg_catalog.text) || '.' || pg_catalog.quote_ident(a.attname::pg_catalog.text),
            a.attname::pg_catalog.text
          ) FROM pg_catalog.pg_attribute a
           WHERE a.attrelid OPERATOR(pg_catalog.=) c.oid AND a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped)
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
        LEFT JOIN root_owner ro ON ro.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
          AND ro.objid OPERATOR(pg_catalog.=) c.oid
        WHERE c.relkind OPERATOR(pg_catalog.<>) 't'::pg_catalog."char"
          AND c.relpersistence OPERATOR(pg_catalog.<>) 't'::pg_catalog."char"
          AND (c.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid OR n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name)

        UNION ALL
        SELECT 'pg_catalog.pg_proc'::pg_catalog.regclass::pg_catalog.oid,
          p.oid,
          CASE p.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END,
          n.nspname::pg_catalog.text,
          'PROC:' || p.prokind::pg_catalog.text || ':' || n.nspname::pg_catalog.text || '.' || p.proname::pg_catalog.text || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
          CASE
            WHEN EXISTS (
              SELECT FROM ext_direct ed
              WHERE ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                AND ed.objid OPERATOR(pg_catalog.=) p.oid AND NOT ed.is_required
            ) THEN 'outside'
            WHEN EXISTS (
              SELECT FROM ext_direct ed
              WHERE ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass
                AND ed.objid OPERATOR(pg_catalog.=) p.oid AND ed.is_required
            ) THEN 'release'
            WHEN n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($3::pg_catalog.text[]) THEN 'release'
            ELSE 'outside'
          END,
          false, NULL
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) p.pronamespace
        WHERE p.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

        UNION ALL
        SELECT 'pg_catalog.pg_type'::pg_catalog.regclass::pg_catalog.oid,
          t.oid,
          CASE WHEN t.typtype OPERATOR(pg_catalog.=) 'd'::pg_catalog."char" THEN 'DOMAIN' ELSE 'TYPE' END,
          n.nspname::pg_catalog.text,
          'TYPE:' || t.typtype::pg_catalog.text || ':' || n.nspname::pg_catalog.text || '.' || t.typname::pg_catalog.text,
          CASE
            WHEN COALESCE(ro.root_oid, 0::pg_catalog.oid) IN (SELECT oid FROM excluded_rels) THEN 'excluded'
            WHEN EXISTS (
              SELECT FROM ext_direct ed
              WHERE (ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass AND ed.objid OPERATOR(pg_catalog.=) t.oid)
                 OR (ed.classid OPERATOR(pg_catalog.=) ro.root_class AND ed.objid OPERATOR(pg_catalog.=) ro.root_oid)
            ) THEN (
              CASE WHEN EXISTS (
                SELECT FROM ext_direct ed
                WHERE ((ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass AND ed.objid OPERATOR(pg_catalog.=) t.oid)
                    OR (ed.classid OPERATOR(pg_catalog.=) ro.root_class AND ed.objid OPERATOR(pg_catalog.=) ro.root_oid))
                  AND NOT ed.is_required
              ) THEN 'outside' ELSE 'release' END
            )
            WHEN n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($3::pg_catalog.text[]) THEN 'release'
            ELSE 'outside'
          END,
          false, NULL
        FROM pg_catalog.pg_type t
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) t.typnamespace
        LEFT JOIN root_owner ro ON ro.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass
          AND ro.objid OPERATOR(pg_catalog.=) t.oid
        WHERE t.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid

        UNION ALL
        SELECT sub.classid, sub.objid, sub.kind, COALESCE(rns.schema, ns.schema, ''),
          sub.kind || ':' || COALESCE(id.identity, sub.objid::pg_catalog.text),
          CASE
            WHEN COALESCE(ro.root_oid, 0::pg_catalog.oid) IN (SELECT oid FROM excluded_rels) THEN 'excluded'
            WHEN EXISTS (
              SELECT FROM ext_direct ed
              WHERE (ed.classid OPERATOR(pg_catalog.=) sub.classid AND ed.objid OPERATOR(pg_catalog.=) sub.objid)
                 OR (ed.classid OPERATOR(pg_catalog.=) ro.root_class AND ed.objid OPERATOR(pg_catalog.=) ro.root_oid)
            ) THEN (
              CASE WHEN EXISTS (
                SELECT FROM ext_direct ed
                WHERE ((ed.classid OPERATOR(pg_catalog.=) sub.classid AND ed.objid OPERATOR(pg_catalog.=) sub.objid)
                    OR (ed.classid OPERATOR(pg_catalog.=) ro.root_class AND ed.objid OPERATOR(pg_catalog.=) ro.root_oid))
                  AND NOT ed.is_required
              ) THEN 'outside' ELSE 'release' END
            )
            WHEN COALESCE(rns.schema, ns.schema) OPERATOR(pg_catalog.=) ANY($3::pg_catalog.text[]) THEN 'release'
            ELSE 'outside'
          END,
          false, NULL
        FROM (
          SELECT 'pg_catalog.pg_constraint'::pg_catalog.regclass::pg_catalog.oid AS classid, oid AS objid, 'CONSTRAINT'::pg_catalog.text AS kind FROM pg_catalog.pg_constraint WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_attrdef'::pg_catalog.regclass::pg_catalog.oid, oid, 'DEFAULT' FROM pg_catalog.pg_attrdef WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_trigger'::pg_catalog.regclass::pg_catalog.oid, oid, 'TRIGGER' FROM pg_catalog.pg_trigger WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_rewrite'::pg_catalog.regclass::pg_catalog.oid, oid, 'RULE' FROM pg_catalog.pg_rewrite WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_policy'::pg_catalog.regclass::pg_catalog.oid, oid, 'POLICY' FROM pg_catalog.pg_policy WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_operator'::pg_catalog.regclass::pg_catalog.oid, oid, 'OPERATOR' FROM pg_catalog.pg_operator WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_opclass'::pg_catalog.regclass::pg_catalog.oid, oid, 'OPERATOR CLASS' FROM pg_catalog.pg_opclass WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_opfamily'::pg_catalog.regclass::pg_catalog.oid, oid, 'OPERATOR FAMILY' FROM pg_catalog.pg_opfamily WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_collation'::pg_catalog.regclass::pg_catalog.oid, oid, 'COLLATION' FROM pg_catalog.pg_collation WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_conversion'::pg_catalog.regclass::pg_catalog.oid, oid, 'CONVERSION' FROM pg_catalog.pg_conversion WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_statistic_ext'::pg_catalog.regclass::pg_catalog.oid, oid, 'STATISTICS' FROM pg_catalog.pg_statistic_ext WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_ts_config'::pg_catalog.regclass::pg_catalog.oid, oid, 'TEXT SEARCH CONFIGURATION' FROM pg_catalog.pg_ts_config WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_ts_dict'::pg_catalog.regclass::pg_catalog.oid, oid, 'TEXT SEARCH DICTIONARY' FROM pg_catalog.pg_ts_dict WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_ts_parser'::pg_catalog.regclass::pg_catalog.oid, oid, 'TEXT SEARCH PARSER' FROM pg_catalog.pg_ts_parser WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_ts_template'::pg_catalog.regclass::pg_catalog.oid, oid, 'TEXT SEARCH TEMPLATE' FROM pg_catalog.pg_ts_template WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_cast'::pg_catalog.regclass::pg_catalog.oid, oid, 'CAST' FROM pg_catalog.pg_cast WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_am'::pg_catalog.regclass::pg_catalog.oid, oid, 'ACCESS METHOD' FROM pg_catalog.pg_am WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_transform'::pg_catalog.regclass::pg_catalog.oid, oid, 'TRANSFORM' FROM pg_catalog.pg_transform WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_language'::pg_catalog.regclass::pg_catalog.oid, oid, 'PROCEDURAL LANGUAGE' FROM pg_catalog.pg_language WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_foreign_data_wrapper'::pg_catalog.regclass::pg_catalog.oid, oid, 'FOREIGN DATA WRAPPER' FROM pg_catalog.pg_foreign_data_wrapper
          UNION ALL SELECT 'pg_catalog.pg_foreign_server'::pg_catalog.regclass::pg_catalog.oid, oid, 'SERVER' FROM pg_catalog.pg_foreign_server
          UNION ALL SELECT 'pg_catalog.pg_user_mapping'::pg_catalog.regclass::pg_catalog.oid, umid, 'USER MAPPING' FROM pg_catalog.pg_user_mappings
          UNION ALL SELECT 'pg_catalog.pg_publication'::pg_catalog.regclass::pg_catalog.oid, oid, 'PUBLICATION' FROM pg_catalog.pg_publication
          UNION ALL SELECT 'pg_catalog.pg_publication_rel'::pg_catalog.regclass::pg_catalog.oid, oid, 'PUBLICATION TABLE' FROM pg_catalog.pg_publication_rel
          UNION ALL SELECT 'pg_catalog.pg_publication_namespace'::pg_catalog.regclass::pg_catalog.oid, oid, 'PUBLICATION TABLES IN SCHEMA' FROM pg_catalog.pg_publication_namespace
          UNION ALL SELECT 'pg_catalog.pg_event_trigger'::pg_catalog.regclass::pg_catalog.oid, oid, 'EVENT TRIGGER' FROM pg_catalog.pg_event_trigger
          UNION ALL SELECT 'pg_catalog.pg_largeobject_metadata'::pg_catalog.regclass::pg_catalog.oid, oid, 'BLOB' FROM pg_catalog.pg_largeobject_metadata
          UNION ALL SELECT 'pg_catalog.pg_amop'::pg_catalog.regclass::pg_catalog.oid, oid, 'AMOP' FROM pg_catalog.pg_amop WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          UNION ALL SELECT 'pg_catalog.pg_amproc'::pg_catalog.regclass::pg_catalog.oid, oid, 'AMPROC' FROM pg_catalog.pg_amproc WHERE oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
        ) sub
        LEFT JOIN root_owner ro ON ro.classid OPERATOR(pg_catalog.=) sub.classid AND ro.objid OPERATOR(pg_catalog.=) sub.objid
        LEFT JOIN obj_ns ns ON ns.classid OPERATOR(pg_catalog.=) sub.classid AND ns.objid OPERATOR(pg_catalog.=) sub.objid
        LEFT JOIN obj_ns rns ON rns.classid OPERATOR(pg_catalog.=) ro.root_class AND rns.objid OPERATOR(pg_catalog.=) ro.root_oid
        LEFT JOIN LATERAL pg_catalog.pg_identify_object(sub.classid, sub.objid, 0) id ON true

        UNION ALL
        SELECT 'pg_catalog.pg_default_acl'::pg_catalog.regclass::pg_catalog.oid,
          a.oid, 'DEFAULT ACL',
          COALESCE(n.nspname::pg_catalog.text, ''),
          'DEFAULT ACL:' || (CASE WHEN a.defaclnamespace OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'global' ELSE 'schema:' || n.nspname::pg_catalog.text END)
            || ':' || pg_catalog.pg_get_userbyid(a.defaclrole) || ':' || a.defaclobjtype::pg_catalog.text,
          CASE
            WHEN a.defaclnamespace OPERATOR(pg_catalog.=) 0::pg_catalog.oid THEN 'release'
            WHEN n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($3::pg_catalog.text[]) THEN 'release'
            ELSE 'outside'
          END,
          (a.defaclnamespace OPERATOR(pg_catalog.<>) 0::pg_catalog.oid AND n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name),
          NULL
        FROM pg_catalog.pg_default_acl a
        LEFT JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) a.defaclnamespace
      )
      SELECT classid::pg_catalog.text AS "classOid",
        objid::pg_catalog.text AS "objOid",
        kind, schema, logical_key AS "logicalKey",
        partition, is_pub_defacl AS "isPublicSchemaDefaultAcl",
        col_tags AS "columnTags"
      FROM all_objs
      `,
      [REQUIRED_PUBLIC_EXTENSIONS, excludedPublicTables, APP_SCHEMAS],
    );

    const objectsByAddress: Record<string, ArchiveCatalogAddress> = {};
    for (const row of addrRows) {
      objectsByAddress[`${row.classOid}:${row.objOid}`] = {
        classOid: row.classOid,
        objOid: row.objOid,
        kind: row.kind,
        schema: row.schema,
        logicalKey: row.logicalKey,
        partition: row.partition,
        isPublicSchemaDefaultAcl: row.isPublicSchemaDefaultAcl,
        columnTags: row.columnTags ?? {},
      };
    }

    const { rows: danglingCandidates } = await db.query<DanglingAclCandidate>(
      `
      ${CLASSIFY_CTE}
      SELECT namespace, "desc", tag, "logicalKey", partition FROM (
        SELECT ''::pg_catalog.text AS namespace,
          'ACL'::pg_catalog.text AS "desc",
          'SCHEMA public'::pg_catalog.text AS tag,
          'SCHEMA:public'::pg_catalog.text AS "logicalKey",
          'release'::pg_catalog.text AS partition
        FROM pg_catalog.pg_namespace n
        WHERE n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name

        UNION ALL
        SELECT ''::pg_catalog.text,
          'COMMENT'::pg_catalog.text,
          'SCHEMA public'::pg_catalog.text,
          'SCHEMA:public'::pg_catalog.text,
          'release'::pg_catalog.text
        FROM pg_catalog.pg_namespace n
        WHERE n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name

        UNION ALL
        SELECT n.nspname::pg_catalog.text,
          'ACL'::pg_catalog.text,
          (CASE WHEN c.relkind OPERATOR(pg_catalog.=) 'S'::pg_catalog."char" THEN 'SEQUENCE ' ELSE 'TABLE ' END)
            || pg_catalog.quote_ident(c.relname),
          'CLASS:' || c.relkind::pg_catalog.text || ':' || n.nspname::pg_catalog.text || '.' || c.relname::pg_catalog.text,
          CASE WHEN ed.is_required AND n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name THEN 'release' ELSE 'outside' END
        FROM ext_direct ed
        JOIN pg_catalog.pg_class c ON c.oid OPERATOR(pg_catalog.=) ed.objid
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
        WHERE ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
          AND c.relkind OPERATOR(pg_catalog.=) ANY(ARRAY['r','p','v','m','f','S']::pg_catalog."char"[])

        UNION ALL
        SELECT n.nspname::pg_catalog.text,
          'ACL'::pg_catalog.text,
          'COLUMN ' || pg_catalog.quote_ident(c.relname) || '.' || pg_catalog.quote_ident(a.attname),
          'COLUMN:' || n.nspname::pg_catalog.text || '.' || c.relname::pg_catalog.text || '.' || a.attname::pg_catalog.text,
          CASE WHEN ed.is_required AND n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name THEN 'release' ELSE 'outside' END
        FROM ext_direct ed
        JOIN pg_catalog.pg_class c ON c.oid OPERATOR(pg_catalog.=) ed.objid
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid OPERATOR(pg_catalog.=) c.oid
        WHERE ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_class'::pg_catalog.regclass
          AND c.relkind OPERATOR(pg_catalog.=) ANY(ARRAY['r','p','v','m','f']::pg_catalog."char"[])
          AND a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped

        UNION ALL
        SELECT n.nspname::pg_catalog.text,
          'ACL'::pg_catalog.text,
          (CASE WHEN p.prokind OPERATOR(pg_catalog.=) 'p'::pg_catalog."char" THEN 'PROCEDURE ' ELSE 'FUNCTION ' END)
            || pg_catalog.quote_ident(p.proname) || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
          'PROC:' || p.prokind::pg_catalog.text || ':' || n.nspname::pg_catalog.text || '.' || p.proname::pg_catalog.text || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')',
          CASE WHEN ed.is_required AND n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name THEN 'release' ELSE 'outside' END
        FROM ext_direct ed
        JOIN pg_catalog.pg_proc p ON p.oid OPERATOR(pg_catalog.=) ed.objid
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) p.pronamespace
        WHERE ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_proc'::pg_catalog.regclass

        UNION ALL
        SELECT n.nspname::pg_catalog.text,
          'ACL'::pg_catalog.text,
          'TYPE ' || pg_catalog.quote_ident(t.typname),
          'TYPE:' || t.typtype::pg_catalog.text || ':' || n.nspname::pg_catalog.text || '.' || t.typname::pg_catalog.text,
          CASE WHEN ed.is_required AND n.nspname OPERATOR(pg_catalog.=) 'public'::pg_catalog.name THEN 'release' ELSE 'outside' END
        FROM ext_direct ed
        JOIN pg_catalog.pg_type t ON t.oid OPERATOR(pg_catalog.=) ed.objid
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) t.typnamespace
        WHERE ed.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_type'::pg_catalog.regclass
      ) cands
      ORDER BY namespace COLLATE pg_catalog."C", "desc" COLLATE pg_catalog."C", tag COLLATE pg_catalog."C"
      `,
      [REQUIRED_PUBLIC_EXTENSIONS],
    );

    return {
      databaseOid: meta.databaseOid,
      databaseName: meta.databaseName,
      dbOwnerName: meta.dbOwnerName,
      publicNamespaceOid: meta.publicNamespaceOid,
      requiredExtensionOids,
      objectsByAddress,
      danglingCandidates,
    };
  } finally {
    await db
      .query(
        `SELECT pg_catalog.set_config('search_path', $1, true),
                pg_catalog.set_config('quote_all_identifiers', $2, true),
                pg_catalog.set_config('row_security', $3, true)`,
        [prior.path, prior.quoting, prior.rowSecurity],
      )
      .catch(() => {});
  }
}

export async function readAppNonmemberExtras(
  db: Client,
): Promise<CatalogObject[]> {
  if (db.getTransactionStatus() !== "T") {
    throw new RehearsalError("App extra catalog read requires a transaction.");
  }
  const {
    rows: [prior],
  } = await db.query<{ path: string; quoting: string }>(`
    SELECT pg_catalog.current_setting('search_path') AS path,
      pg_catalog.current_setting('quote_all_identifiers') AS quoting
  `);
  try {
    await db.query(
      `SELECT pg_catalog.set_config('search_path', 'pg_catalog', true),
              pg_catalog.set_config('quote_all_identifiers', 'on', true)`,
    );
    const { rows } = await db.query<CatalogObject>(
      `
      SELECT kind, schema, '' AS "table", name, definition, details FROM (
        SELECT 'operator'::pg_catalog.text AS kind,
          n.nspname::pg_catalog.text AS schema,
          pg_catalog.format('%s(%s,%s)',
            o.oprname,
            CASE WHEN o.oprleft OPERATOR(pg_catalog.<>) 0::pg_catalog.oid THEN pg_catalog.format_type(o.oprleft, -1) ELSE 'NONE' END,
            CASE WHEN o.oprright OPERATOR(pg_catalog.<>) 0::pg_catalog.oid THEN pg_catalog.format_type(o.oprright, -1) ELSE 'NONE' END
          ) AS name,
          pg_catalog.jsonb_build_array(
            pg_catalog.format_type(o.oprresult, -1),
            o.oprcode::pg_catalog.regprocedure::pg_catalog.text,
            o.oprcom::pg_catalog.regoperator::pg_catalog.text,
            o.oprnegate::pg_catalog.regoperator::pg_catalog.text,
            o.oprcanhash, o.oprcanmerge
          )::pg_catalog.text AS definition,
          pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
            'owner', pg_catalog.md5(pg_catalog.pg_get_userbyid(o.oprowner)),
            'comment', pg_catalog.md5(pg_catalog.obj_description(o.oid, 'pg_operator'))
          )) AS details
        FROM pg_catalog.pg_operator o
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) o.oprnamespace
        WHERE n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($1::pg_catalog.text[])
          AND o.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          AND NOT EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_operator'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) o.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
          )

        UNION ALL
        SELECT 'collation',
          n.nspname::pg_catalog.text,
          co.collname::pg_catalog.text,
          pg_catalog.jsonb_build_array(
            co.collprovider::pg_catalog.text, co.collisdeterministic,
            co.collcollate, co.collctype, co.colllocale, co.collicurules
          )::pg_catalog.text,
          pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
            'owner', pg_catalog.md5(pg_catalog.pg_get_userbyid(co.collowner)),
            'comment', pg_catalog.md5(pg_catalog.obj_description(co.oid, 'pg_collation'))
          ))
        FROM pg_catalog.pg_collation co
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) co.collnamespace
        WHERE n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($1::pg_catalog.text[])
          AND co.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          AND NOT EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_collation'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) co.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
          )

        UNION ALL
        SELECT 'conversion',
          n.nspname::pg_catalog.text,
          cv.conname::pg_catalog.text,
          pg_catalog.jsonb_build_array(
            pg_catalog.pg_encoding_to_char(cv.conforencoding),
            pg_catalog.pg_encoding_to_char(cv.contoencoding),
            cv.conproc::pg_catalog.regprocedure::pg_catalog.text, cv.condefault
          )::pg_catalog.text,
          pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
            'owner', pg_catalog.md5(pg_catalog.pg_get_userbyid(cv.conowner)),
            'comment', pg_catalog.md5(pg_catalog.obj_description(cv.oid, 'pg_conversion'))
          ))
        FROM pg_catalog.pg_conversion cv
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) cv.connamespace
        WHERE n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($1::pg_catalog.text[])
          AND cv.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          AND NOT EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_conversion'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) cv.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
          )

        UNION ALL
        SELECT 'text search configuration',
          n.nspname::pg_catalog.text,
          tc.cfgname::pg_catalog.text,
          pg_catalog.format('%I.%I', pn.nspname, tp.prsname),
          pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
            'owner', pg_catalog.md5(pg_catalog.pg_get_userbyid(tc.cfgowner)),
            'comment', pg_catalog.md5(pg_catalog.obj_description(tc.oid, 'pg_ts_config'))
          ))
        FROM pg_catalog.pg_ts_config tc
        JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) tc.cfgnamespace
        JOIN pg_catalog.pg_ts_parser tp ON tp.oid OPERATOR(pg_catalog.=) tc.cfgparser
        JOIN pg_catalog.pg_namespace pn ON pn.oid OPERATOR(pg_catalog.=) tp.prsnamespace
        WHERE n.nspname::pg_catalog.text OPERATOR(pg_catalog.=) ANY($1::pg_catalog.text[])
          AND tc.oid OPERATOR(pg_catalog.>=) 16384::pg_catalog.oid
          AND NOT EXISTS (
            SELECT FROM pg_catalog.pg_depend d
            WHERE d.classid OPERATOR(pg_catalog.=) 'pg_catalog.pg_ts_config'::pg_catalog.regclass
              AND d.objid OPERATOR(pg_catalog.=) tc.oid
              AND d.deptype OPERATOR(pg_catalog.=) 'e'::pg_catalog."char"
          )
      ) extras
      ORDER BY kind COLLATE pg_catalog."C", schema COLLATE pg_catalog."C", name COLLATE pg_catalog."C"
      `,
      [APP_SCHEMAS],
    );
    return rows;
  } finally {
    await db
      .query(
        `SELECT pg_catalog.set_config('search_path', $1, true),
                pg_catalog.set_config('quote_all_identifiers', $2, true)`,
        [prior.path, prior.quoting],
      )
      .catch(() => {});
  }
}
