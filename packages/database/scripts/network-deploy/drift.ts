import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import type { Client } from "pg";
import {
  type CatalogObject,
  objectKey,
  quote,
  readCatalog,
  readSplitCatalog,
  sqlState,
  userSchemas,
} from "../network-rehearsal/catalog.js";
import { matchesMoveMarker } from "../network-rehearsal/move.js";
import { readAssetOutcome } from "../network-rehearsal/outcome.js";
import { placementRecord } from "../network-rehearsal/record.js";
import recordedOutcome from "../network-rehearsal/split-outcome.json" with {
  type: "json",
};
import { compareNetworks } from "./baseline-generator.js";

const EXPECTED_SCHEMAS = ["mainnet", "preprod", "public", "shared"] as const;
const DUMP_SCHEMAS = ["shared", "mainnet", "preprod", "public"] as const;
const DEFAULT_RESTRICT_KEY = "NetworkThreeSchemaDrift";

export type DriftSource =
  | "schemas"
  | "catalog"
  | "symmetry"
  | "outcome"
  | "pg_dump"
  | "boundary"
  | "hooks";

export interface DriftDifference {
  source: DriftSource;
  schema: string;
  key: string;
  reason: string;
}

export interface ThreeSchemaDriftResult {
  ok: boolean;
  differences: DriftDifference[];
}

export interface AssetOutcome {
  routines: Record<string, string>;
  triggers: Record<string, string>;
}

export interface ThreeSchemaDriftDumpOptions {
  targetUrl: string | URL;
  expectedUrl: string | URL;
  pgDump?: string;
  restrictKey?: string;
}

export interface CheckThreeSchemaDriftOptions {
  allowPlacementRecord?: boolean;
  allowMoveMarkerRunId?: string;
  expectedOutcome?: AssetOutcome;
  dump?: ThreeSchemaDriftDumpOptions;
}

class DriftError extends Error {}

const cmp = (a: string, b: string) => (a < b ? -1 : Number(a !== b));
const diff = (
  source: DriftSource,
  schema: string,
  key: string,
  reason: string,
): DriftDifference => ({ source, schema, key, reason });

// The registration rules. Protected is what the application is made of: the three
// schemas, the required extensions with their members, and ordinary objects in
// public. Common is what initdb created, the public schema and TOAST. Everything
// else is outside, and so is anything the rules cannot classify. Every set comes
// from the catalog or from the reference; no object, role or extension is named.

// The required extensions, defined once: those the reference holds in public and
// that were created after initdb (OID 16384 or above).
const REQUIRED = `
SELECT coalesce(array_agg(e.extname::text ORDER BY e.extname COLLATE "C"), '{}')::text[] AS names
FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
WHERE n.nspname = 'public' AND e.oid >= 16384`;

// Members of every extension, and what a member owns. An initdb extension is tagged:
// its initdb members stay common by OID, and a member it gained later is refused.
const MEMBERS = `
WITH RECURSIVE
app(oid) AS (SELECT oid FROM pg_namespace WHERE nspname IN ('shared', 'mainnet', 'preprod')),
req(name) AS (SELECT unnest($1::text[])),
ext(classid, objid, extname, required, initdb) AS (
  SELECT d.classid, d.objid, e.extname::text, e.extname IN (SELECT name FROM req), e.oid < 16384
  FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid
  WHERE d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e'
  UNION
  SELECT d.classid, d.objid, x.extname, x.required, x.initdb FROM ext x
  JOIN pg_depend d ON d.refclassid = x.classid AND d.refobjid = x.objid AND d.deptype IN ('i', 'a')
)`;

// The definition of every member of a required extension, per catalog class, as one
// fingerprint that target and reference must share. The CASE has no ELSE: a class it
// does not know gives NULL, and one such object refuses even when both sides agree.
// Values sit in JSON arrays, so a NULL keeps its slot.
const MEMBER_DEFINITIONS = `${MEMBERS},
r5 AS (
  SELECT x.extname, x.classid::regclass::text AS class, (pg_identify_object(x.classid, x.objid, 0)).identity,
    CASE x.classid
    WHEN 'pg_proc'::regclass THEN (SELECT jsonb_build_array(p.prokind, l.lanname, p.prosrc, p.probin,
        pg_get_function_sqlbody(p.oid), pg_get_function_arguments(p.oid), pg_get_function_result(p.oid),
        p.proretset, p.provolatile, p.proisstrict, p.prosecdef, p.proleakproof, p.proparallel, p.procost,
        p.prorows, p.prosupport::regprocedure, p.proconfig, pg_get_userbyid(p.proowner), p.proacl::text,
        (SELECT jsonb_build_array(a.aggkind, a.aggnumdirectargs, a.aggtransfn::regprocedure,
            a.aggfinalfn::regprocedure, a.aggcombinefn::regprocedure, a.aggserialfn::regprocedure,
            a.aggdeserialfn::regprocedure, a.aggmtransfn::regprocedure, a.aggminvtransfn::regprocedure,
            a.aggmfinalfn::regprocedure, a.aggfinalextra, a.aggmfinalextra, a.aggfinalmodify, a.aggmfinalmodify,
            a.aggsortop::regoperator, a.aggtranstype::regtype, a.aggtransspace, a.aggmtranstype::regtype,
            a.aggmtransspace, a.agginitval, a.aggminitval)
          FROM pg_aggregate a WHERE a.aggfnoid = p.oid))
      FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = x.objid)
    WHEN 'pg_operator'::regclass THEN (SELECT jsonb_build_array(o.oprkind, o.oprcanmerge, o.oprcanhash,
        o.oprleft::regtype, o.oprright::regtype, o.oprresult::regtype, o.oprcom::regoperator,
        o.oprnegate::regoperator, o.oprcode::regprocedure, o.oprrest::regprocedure, o.oprjoin::regprocedure,
        pg_get_userbyid(o.oprowner))
      FROM pg_operator o WHERE o.oid = x.objid)
    WHEN 'pg_cast'::regclass THEN (SELECT jsonb_build_array(c.castsource::regtype, c.casttarget::regtype,
        c.castfunc::regprocedure, c.castcontext, c.castmethod)
      FROM pg_cast c WHERE c.oid = x.objid)
    WHEN 'pg_type'::regclass THEN (SELECT jsonb_build_array(t.typtype, t.typlen, t.typbyval, t.typcategory,
        t.typispreferred, t.typisdefined, t.typdelim, t.typrelid::regclass, t.typsubscript::regprocedure,
        t.typelem::regtype, t.typarray::regtype, t.typinput::regprocedure, t.typoutput::regprocedure,
        t.typreceive::regprocedure, t.typsend::regprocedure, t.typmodin::regprocedure,
        t.typmodout::regprocedure, t.typanalyze::regprocedure, t.typalign, t.typstorage, t.typnotnull,
        t.typbasetype::regtype, t.typtypmod, t.typndims, t.typcollation::regcollation, t.typdefault,
        pg_get_userbyid(t.typowner), t.typacl::text,
        (SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid))
      FROM pg_type t WHERE t.oid = x.objid)
    WHEN 'pg_am'::regclass THEN (SELECT jsonb_build_array(a.amname, a.amhandler::regprocedure, a.amtype)
      FROM pg_am a WHERE a.oid = x.objid)
    WHEN 'pg_ts_dict'::regclass THEN (SELECT jsonb_build_array(
        (pg_identify_object('pg_ts_template'::regclass, d.dicttemplate, 0)).identity, d.dictinitoption,
        pg_get_userbyid(d.dictowner))
      FROM pg_ts_dict d WHERE d.oid = x.objid)
    WHEN 'pg_ts_template'::regclass THEN (SELECT jsonb_build_array(t.tmplinit::regprocedure,
        t.tmpllexize::regprocedure)
      FROM pg_ts_template t WHERE t.oid = x.objid)
    WHEN 'pg_opclass'::regclass THEN (SELECT jsonb_build_array(m.amname, c.opcintype::regtype,
        (pg_identify_object('pg_opfamily'::regclass, c.opcfamily, 0)).identity, c.opcdefault,
        c.opckeytype::regtype, pg_get_userbyid(c.opcowner))
      FROM pg_opclass c JOIN pg_am m ON m.oid = c.opcmethod WHERE c.oid = x.objid)
    WHEN 'pg_opfamily'::regclass THEN (SELECT jsonb_build_array(m.amname, pg_get_userbyid(f.opfowner))
      FROM pg_opfamily f JOIN pg_am m ON m.oid = f.opfmethod WHERE f.oid = x.objid)
    WHEN 'pg_amop'::regclass THEN (SELECT jsonb_build_array(
        (pg_identify_object('pg_opfamily'::regclass, a.amopfamily, 0)).identity, m.amname,
        a.amoplefttype::regtype, a.amoprighttype::regtype, a.amopstrategy, a.amoppurpose,
        a.amopopr::regoperator, (pg_identify_object('pg_opfamily'::regclass, a.amopsortfamily, 0)).identity)
      FROM pg_amop a JOIN pg_am m ON m.oid = a.amopmethod WHERE a.oid = x.objid)
    WHEN 'pg_amproc'::regclass THEN (SELECT jsonb_build_array(
        (pg_identify_object('pg_opfamily'::regclass, a.amprocfamily, 0)).identity,
        a.amproclefttype::regtype, a.amprocrighttype::regtype, a.amprocnum, a.amproc::regprocedure)
      FROM pg_amproc a WHERE a.oid = x.objid)
    END AS def
  FROM ext x WHERE x.required
)
SELECT extname, class, count(*)::int AS objects, (count(*) FILTER (WHERE def IS NULL))::int AS unsupported,
  md5(string_agg(identity || E'\\t' || coalesce(def::text, 'UNSUPPORTED'), E'\\n'
    ORDER BY identity COLLATE "C", def::text COLLATE "C")) AS hash
FROM r5 GROUP BY extname, class`;

// What the target must not hold, one row per finding, and two lists the comparison
// tolerates on the target only: the extra extensions and the default-privilege
// entries of public that pass every condition.
const RULES = `${MEMBERS},
-- No edge in either direction between protected and outside.
edge(kind, classid, objid, refclassid, refobjid) AS (
  SELECT 'depend ' || deptype::text, classid, objid, refclassid, refobjid FROM pg_depend
  UNION ALL SELECT 'inherits', 'pg_class'::regclass, inhrelid, 'pg_class'::regclass, inhparent FROM pg_inherits
  UNION ALL SELECT 'foreign key', 'pg_class'::regclass, conrelid, 'pg_class'::regclass, confrelid
    FROM pg_constraint WHERE contype = 'f'
), node AS (
  SELECT classid, objid FROM edge UNION SELECT refclassid, refobjid FROM edge
), side AS (
  SELECT n.classid, n.objid, i.identity, CASE
      WHEN n.objid < 16384 THEN 'common'
      WHEN n.classid = 'pg_namespace'::regclass THEN CASE
        WHEN i.name IN ('shared', 'mainnet', 'preprod') THEN 'protected'
        WHEN i.name = 'public' THEN 'common' ELSE 'outside' END
      WHEN n.classid = 'pg_extension'::regclass THEN
        CASE WHEN i.name IN (SELECT name FROM req) THEN 'protected' ELSE 'outside' END
      WHEN s.schema IN ('shared', 'mainnet', 'preprod') THEN 'protected'
      WHEN x.required THEN 'protected'
      WHEN x.required = false THEN 'outside'
      WHEN s.schema = 'public' THEN 'protected'
      WHEN s.schema = 'pg_toast' OR a.type = 'default acl' THEN 'common'
      ELSE 'outside' END AS side, s.schema, x.required IS NOT NULL AS member
  FROM node n
  LEFT JOIN (SELECT classid, objid, bool_and(required) AS required FROM ext GROUP BY 1, 2) x
    ON x.classid = n.classid AND x.objid = n.objid
  CROSS JOIN LATERAL pg_identify_object(n.classid, n.objid, 0) i
  CROSS JOIN LATERAL pg_identify_object_as_address(n.classid, n.objid, 0) a
  CROSS JOIN LATERAL (SELECT coalesce(i.schema, CASE
      WHEN a.type IN ('trigger', 'rule', 'policy', 'table constraint', 'default value',
        'publication relation', 'publication namespace') THEN a.object_names[1]
      WHEN a.type IN ('operator of access method', 'function of access method') THEN a.object_names[2]
    END) AS schema) s
), crossing AS (
  SELECT DISTINCT e.kind, a.identity AS from_object, b.identity AS to_object
  FROM edge e
  JOIN side a ON a.classid = e.classid AND a.objid = e.objid
  JOIN side b ON b.classid = e.refclassid AND b.objid = e.refobjid
  WHERE (a.side, b.side) IN (('protected', 'outside'), ('outside', 'protected'))
),
-- No extension member in a role schema, and no role schema that is a member.
rolemember AS (
  SELECT DISTINCT identity FROM side
  WHERE member AND classid <> 'pg_namespace'::regclass AND schema IN ('shared', 'mainnet', 'preprod')
  UNION
  SELECT 'schema ' || n.nspname FROM pg_depend d
  JOIN pg_namespace n ON n.oid = d.objid AND d.classid = 'pg_namespace'::regclass
  WHERE d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e' AND n.oid IN (SELECT oid FROM app)
),
-- Objects created after initdb in the two system schemas. No dependency walk finds
-- them: pg_catalog is pinned, so no pg_depend row points at it.
sysobj(oid) AS (
  SELECT o.oid FROM (
    SELECT oid, relnamespace AS nsp FROM pg_class UNION ALL SELECT oid, pronamespace FROM pg_proc
    UNION ALL SELECT oid, typnamespace FROM pg_type UNION ALL SELECT oid, oprnamespace FROM pg_operator
    UNION ALL SELECT oid, collnamespace FROM pg_collation UNION ALL SELECT oid, connamespace FROM pg_conversion
    UNION ALL SELECT oid, opcnamespace FROM pg_opclass UNION ALL SELECT oid, opfnamespace FROM pg_opfamily
    UNION ALL SELECT oid, cfgnamespace FROM pg_ts_config UNION ALL SELECT oid, dictnamespace FROM pg_ts_dict
    UNION ALL SELECT oid, prsnamespace FROM pg_ts_parser UNION ALL SELECT oid, tmplnamespace FROM pg_ts_template
    UNION ALL SELECT oid, stxnamespace FROM pg_statistic_ext) o
  JOIN pg_namespace n ON n.oid = o.nsp
  WHERE n.nspname IN ('pg_catalog', 'information_schema') AND o.oid >= 16384
),
-- Every routine of any kind, operator, type and relation name.
named(classid, objid, nsp, name) AS (
  SELECT 'pg_proc'::regclass, oid, pronamespace, proname::text FROM pg_proc
  UNION ALL SELECT 'pg_operator'::regclass, oid, oprnamespace, oprname::text FROM pg_operator
  UNION ALL SELECT 'pg_type'::regclass, oid, typnamespace, typname::text FROM pg_type
  UNION ALL SELECT 'pg_class'::regclass, oid, relnamespace, relname::text FROM pg_class
), taken(name) AS (
  SELECT n.name FROM named n WHERE n.nsp IN (SELECT oid FROM app) OR n.nsp = 'pg_catalog'::regnamespace
  UNION
  SELECT n.name FROM named n JOIN ext x ON x.classid = n.classid AND x.objid = n.objid WHERE x.required
), extra AS (
  SELECT n.classid, n.objid, n.name, x.extname FROM named n
  JOIN ext x ON x.classid = n.classid AND x.objid = n.objid
  WHERE NOT x.required AND n.nsp = 'public'::regnamespace
), badcast AS (
  SELECT c.oid FROM pg_cast c WHERE c.oid >= 16384 AND NOT EXISTS (
    SELECT FROM ext m JOIN ext t ON t.extname = m.extname AND t.classid = 'pg_type'::regclass
      AND t.objid IN (c.castsource, c.casttarget)
    WHERE m.classid = 'pg_cast'::regclass AND m.objid = c.oid)
),
-- Default privileges: one row per entry, each condition as a boolean.
appowner(role) AS (
  SELECT nspowner FROM pg_namespace WHERE oid IN (SELECT oid FROM app)
  UNION SELECT relowner FROM pg_class WHERE relnamespace IN (SELECT oid FROM app)
  UNION SELECT proowner FROM pg_proc WHERE pronamespace IN (SELECT oid FROM app)
  UNION SELECT typowner FROM pg_type WHERE typnamespace IN (SELECT oid FROM app)
  UNION SELECT oprowner FROM pg_operator WHERE oprnamespace IN (SELECT oid FROM app)
  UNION SELECT collowner FROM pg_collation WHERE collnamespace IN (SELECT oid FROM app)
  UNION SELECT stxowner FROM pg_statistic_ext WHERE stxnamespace IN (SELECT oid FROM app)
  UNION SELECT opcowner FROM pg_opclass WHERE opcnamespace IN (SELECT oid FROM app)
  UNION SELECT opfowner FROM pg_opfamily WHERE opfnamespace IN (SELECT oid FROM app)
  UNION SELECT conowner FROM pg_conversion WHERE connamespace IN (SELECT oid FROM app)
  UNION SELECT dictowner FROM pg_ts_dict WHERE dictnamespace IN (SELECT oid FROM app)
  UNION SELECT cfgowner FROM pg_ts_config WHERE cfgnamespace IN (SELECT oid FROM app)
), dacl AS (
  SELECT pg_get_userbyid(a.defaclrole)::text AS creator, a.defaclobjtype::text AS objtype, n.nspname = 'public' AS in_public,
    a.defaclrole IN (SELECT role FROM appowner) AS owns_app,
    EXISTS (SELECT FROM pg_extension e WHERE e.extowner = a.defaclrole AND e.oid >= 16384
      AND e.extname IN (SELECT name FROM req)) AS owns_req,
    EXISTS (SELECT FROM pg_auth_members m WHERE m.roleid = a.defaclrole) AS has_member,
    coalesce(cardinality(a.defaclacl), 0) = 0 AS empty,
    EXISTS (SELECT FROM aclexplode(a.defaclacl) g WHERE g.grantee = 0) AS to_public,
    EXISTS (SELECT FROM aclexplode(a.defaclacl) g LEFT JOIN pg_roles r ON r.oid = g.grantee
      WHERE g.grantee <> 0 AND (r.oid IS NULL OR r.rolcanlogin)) AS to_login
  FROM pg_default_acl a LEFT JOIN pg_namespace n ON n.oid = a.defaclnamespace
)
SELECT 'boundary' AS source, '' AS schema, from_object || ' -> ' || to_object AS key, 'crossing ' || kind AS reason
  FROM crossing
UNION ALL SELECT 'boundary', '', identity, 'extension member in a role schema' FROM rolemember
UNION ALL SELECT 'boundary', n.nspname::text, 'extension ' || e.extname, 'installed in a role schema'
  FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE n.oid IN (SELECT oid FROM app)
UNION ALL SELECT 'hooks', '', 'event trigger ' || evtname, 'enabled' FROM pg_event_trigger WHERE evtenabled <> 'D'
UNION ALL SELECT 'hooks', '', 'subscription ' || subname, 'enabled' FROM pg_subscription
  WHERE subenabled AND subdbid = (SELECT oid FROM pg_database WHERE datname = current_database())
UNION ALL SELECT 'hooks', '', 'publication ' || pubname, 'for all tables' FROM pg_publication WHERE puballtables
UNION ALL SELECT 'boundary', '', 'role and database settings', count(*) || ' apply to this database'
  FROM pg_db_role_setting
  WHERE setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database())) HAVING count(*) > 0
UNION ALL SELECT 'boundary', n.nspname::text, 'schema ' || n.nspname, 'named like a role that can log in'
  FROM pg_namespace n JOIN pg_roles r ON r.rolname = n.nspname AND r.rolcanlogin
UNION ALL SELECT 'boundary', '', 'system schemas', count(*) || ' objects created after initdb'
  FROM sysobj HAVING count(*) > 0
UNION ALL SELECT DISTINCT 'boundary', '', (pg_identify_object(classid, objid, 0)).identity,
    'member of an initdb extension created after initdb'
  FROM ext WHERE initdb AND objid >= 16384
UNION ALL SELECT 'boundary', '', 'default path', 'not the standard one'
  WHERE NOT coalesce((SELECT reset_val = '"$user", public' FROM pg_settings WHERE name = 'search_path'), false)
UNION ALL SELECT 'boundary', 'public', (pg_identify_object(classid, objid, 0)).identity,
    'extra extension ' || extname || ' takes a name the application resolves'
  FROM extra WHERE name IN (SELECT name FROM taken)
UNION ALL SELECT 'boundary', '', (pg_identify_object('pg_cast'::regclass, oid, 0)).identity,
    'cast outside an extension that holds one of its types'
  FROM badcast
UNION ALL SELECT 'extension', '', e.extname::text, '' FROM pg_extension e
  WHERE e.oid >= 16384 AND e.extname NOT IN (SELECT name FROM req)
UNION ALL SELECT 'default privileges', '', creator, objtype FROM dacl
  WHERE in_public AND NOT (owns_app OR owns_req OR has_member OR empty OR to_public OR to_login)`;

interface RuleRow {
  source: string;
  schema: string;
  key: string;
  reason: string;
}

interface MemberRow {
  extname: string;
  class: string;
  objects: number;
  unsupported: number;
  hash: string;
}

function compareMembers(
  target: readonly MemberRow[],
  expected: readonly MemberRow[],
) {
  const byKey = (rows: readonly MemberRow[]) =>
    new Map(rows.map((row) => [`${row.extname} ${row.class}`, row]));
  const targetMap = byKey(target);
  const expectedMap = byKey(expected);
  const diffs: DriftDifference[] = [];
  for (const key of [
    ...new Set([...targetMap.keys(), ...expectedMap.keys()]),
  ].sort(cmp)) {
    const act = targetMap.get(key);
    const exp = expectedMap.get(key);
    if (act?.unsupported || exp?.unsupported)
      diffs.push(diff("boundary", "public", key, "unsupported member class"));
    else if (act?.objects !== exp?.objects || act?.hash !== exp?.hash)
      diffs.push(diff("boundary", "public", key, "member definitions differ"));
  }
  return diffs;
}

const isPublicDefaults = (row: CatalogObject) =>
  row.kind === "default privileges" &&
  row.schema === "public" &&
  row.details.schemaScoped === true;
// One tuple per entry: creator, object type, access list.
const defaultEntries = (row: CatalogObject | undefined): string[][] =>
  row?.definition ? JSON.parse(row.definition) : [];

// What the target may hold beyond the reference, taken out before the comparison:
// each extra extension with its relations in public, and whole default-privilege
// entries of public that pass. The same entry on the reference is compared instead.
function projectTarget(
  rows: readonly CatalogObject[],
  expected: readonly CatalogObject[],
  extras: ReadonlySet<string>,
  tolerated: ReadonlySet<string>,
) {
  const extra = (row: CatalogObject) =>
    row.schema === "public" &&
    !row.table &&
    extras.has(row.kind === "extension" ? row.name : row.details.extension!);
  const relations = new Set(
    rows
      .filter((row) => extra(row) && row.kind !== "extension")
      .map((row) => row.name),
  );
  const reference = new Set(
    defaultEntries(expected.find(isPublicDefaults)).map((e) =>
      JSON.stringify(e),
    ),
  );
  return rows.flatMap((row) => {
    if (extra(row)) return [];
    if (row.schema === "public" && row.table && relations.has(row.table))
      return [];
    if (!isPublicDefaults(row)) return [row];
    const kept = defaultEntries(row).filter(
      (e) =>
        !tolerated.has(JSON.stringify([e[0], e[1]])) ||
        reference.has(JSON.stringify(e)),
    );
    return kept.length ? [{ ...row, definition: JSON.stringify(kept) }] : [];
  });
}

const isTableObject = (row: CatalogObject, table: string) =>
  (row.kind === "table" && row.name === table) || row.table === table;
const isMainnetMarkerRow = (row: CatalogObject) =>
  row.kind === "schema comment" && row.schema === "mainnet";

function stripMainnetMarker(dump: Buffer, marker: string): Buffer {
  const literal = marker
    .replaceAll("'", "''")
    .replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = new RegExp(
    `^--\\n-- Name: SCHEMA mainnet; Type: COMMENT; Schema: -; Owner: [^\\n]+\\n--\\n\\nCOMMENT ON SCHEMA mainnet IS '${literal}';\\n\\n\\n`,
    "m",
  );
  return Buffer.from(dump.toString("utf8").replace(block, ""), "utf8");
}

function filterCatalog(rows: CatalogObject[], allowPlacementRecord: boolean) {
  return rows.filter(
    (row) =>
      !isTableObject(row, "_prisma_migrations") &&
      !(
        allowPlacementRecord &&
        row.schema === placementRecord.schema &&
        isTableObject(row, placementRecord.name)
      ),
  );
}

function compareSchemas(
  actual: readonly string[],
  side: "target" | "expected",
) {
  const present = new Set(actual);
  const expectedSet = new Set<string>(EXPECTED_SCHEMAS);
  return [
    ...EXPECTED_SCHEMAS.filter((s) => !present.has(s)).map((s) =>
      diff("schemas", s, s, `missing on ${side}`),
    ),
    // An extra schema on the target is outside: the registration rules judge it.
    ...actual
      .filter((s) => side === "expected" && !expectedSet.has(s))
      .map((s) => diff("schemas", s, s, `extra on ${side}`)),
  ];
}

function compareCatalogs(
  targetRows: readonly CatalogObject[],
  expectedRows: readonly CatalogObject[],
) {
  const targetMap = new Map(targetRows.map((row) => [objectKey(row), row]));
  const expectedMap = new Map(expectedRows.map((row) => [objectKey(row), row]));
  const diffs: DriftDifference[] = [];
  for (const key of [
    ...new Set([...targetMap.keys(), ...expectedMap.keys()]),
  ].sort(cmp)) {
    const act = targetMap.get(key);
    const exp = expectedMap.get(key);
    if (!act && exp) diffs.push(diff("catalog", exp.schema, key, "missing"));
    else if (act && !exp) diffs.push(diff("catalog", act.schema, key, "extra"));
    else if (act && exp && !isDeepStrictEqual(act, exp))
      diffs.push(diff("catalog", act.schema, key, "changed"));
  }
  return diffs;
}

function compareOutcome(
  actual: AssetOutcome,
  reference: AssetOutcome,
  side: "target" | "expected",
) {
  const diffs: DriftDifference[] = [];
  for (const group of ["routines", "triggers"] as const) {
    const keys = [
      ...new Set([
        ...Object.keys(actual[group]),
        ...Object.keys(reference[group]),
      ]),
    ].sort(cmp);
    for (const key of keys) {
      const act = actual[group][key];
      const ref = reference[group][key];
      if (act === ref) continue;
      const dot = key.indexOf(".");
      const schema = (dot >= 0 ? key.slice(0, dot) : key).replaceAll('"', "");
      const reason =
        act === undefined
          ? `missing on ${side}`
          : ref === undefined
            ? `extra on ${side}`
            : `differs on ${side}`;
      diffs.push(diff("outcome", schema, `${group}:${key}`, reason));
    }
  }
  return diffs;
}

function parsePostgresUrl(value: string | URL, side: string): string {
  let url: URL;
  try {
    url = value instanceof URL ? value : new URL(value);
  } catch {
    throw new DriftError(`Invalid ${side} database URL`);
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new DriftError(`Unsupported ${side} database URL protocol`);
  }
  return url.href;
}

function runPgDump(
  cmd: readonly string[],
  urlHref: string,
  schema: (typeof DUMP_SCHEMAS)[number],
  major: number,
  allowPlacementRecord: boolean,
  restrictKey: string,
  side: "target" | "expected",
  snapshot: string,
  extensions: readonly string[],
): Buffer {
  const [program, ...prefix] = cmd;
  const args = [
    ...prefix,
    "--schema-only",
    `--schema=${schema}`,
    `--exclude-table=${schema}._prisma_migrations`,
    `--restrict-key=${restrictKey}`,
    `--snapshot=${snapshot}`,
  ];
  if (schema === "public") {
    // Only the required extensions, each as a literal name. Access lists of public
    // are compared as catalog rows and as member definitions.
    args.push("--no-acl", ...extensions.map((e) => `--extension=${quote(e)}`));
    if (allowPlacementRecord)
      args.push(
        `--exclude-table=${placementRecord.schema}.${placementRecord.name}`,
      );
  }
  if (major >= 18) args.push("--no-statistics");
  args.push(urlHref);

  const result = spawnSync(program, args, {
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  if (result.error || result.signal || result.status !== 0) {
    throw new DriftError(`pg_dump failed for schema ${schema} (${side})`);
  }
  const sentinel = schema === "public" ? "CREATE EXTENSION" : "CREATE TABLE";
  if (!result.stdout.includes(sentinel)) {
    throw new DriftError(
      `pg_dump self-check failed for schema ${schema} (${side})`,
    );
  }
  return result.stdout;
}

async function exportSnapshot(db: Client): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "SELECT pg_catalog.pg_export_snapshot() AS id",
  );
  return rows[0].id;
}

async function readServerMajor(db: Client): Promise<number> {
  const { rows } = await db.query<{ server_version_num: string }>(
    "SHOW server_version_num",
  );
  return Math.floor(Number(rows[0].server_version_num) / 10000);
}

export async function checkThreeSchemaDrift(
  target: Client,
  expected: Client,
  options?: CheckThreeSchemaDriftOptions,
): Promise<ThreeSchemaDriftResult> {
  if (target === expected)
    throw new DriftError("Expected distinct target and expected connections");
  if (
    target.getTransactionStatus() !== "I" ||
    expected.getTransactionStatus() !== "I"
  ) {
    throw new DriftError("Expected idle database connections");
  }

  const allowPlacementRecord = options?.allowPlacementRecord === true;
  const referenceOutcome = options?.expectedOutcome ?? recordedOutcome;
  const differences: DriftDifference[] = [];
  let targetMoveMarker: string | null = null;
  let missingRequiredSchema = false;
  let targetTx = false;
  let expectedTx = false;
  let failed = false;

  try {
    await target.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    targetTx = true;
    await expected.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expectedTx = true;

    const targetSchemas = await userSchemas(target);
    const expectedSchemas = await userSchemas(expected);
    const schemaDiffs = [
      ...compareSchemas(targetSchemas, "target"),
      ...compareSchemas(expectedSchemas, "expected"),
    ];
    differences.push(...schemaDiffs);
    missingRequiredSchema = schemaDiffs.some(
      (d) =>
        d.reason === "missing on target" || d.reason === "missing on expected",
    );

    if (!missingRequiredSchema) {
      // The rules read every name with its schema, whatever path the caller has.
      await target.query("SET LOCAL search_path = ''");
      await expected.query("SET LOCAL search_path = ''");
      const required = (await expected.query<{ names: string[] }>(REQUIRED))
        .rows[0].names;
      if (!required.length)
        differences.push(
          diff("boundary", "public", "required extensions", "none on expected"),
        );
      const extras = new Set<string>();
      const tolerated = new Set<string>();
      for (const row of (await target.query<RuleRow>(RULES, [required])).rows) {
        if (row.source === "extension") extras.add(row.key);
        else if (row.source === "default privileges")
          tolerated.add(JSON.stringify([row.key, row.reason]));
        else
          differences.push(
            diff(row.source as DriftSource, row.schema, row.key, row.reason),
          );
      }
      differences.push(
        ...compareMembers(
          (await target.query<MemberRow>(MEMBER_DEFINITIONS, [required])).rows,
          (await expected.query<MemberRow>(MEMBER_DEFINITIONS, [required]))
            .rows,
        ),
      );

      // readSplitCatalog leaves both sessions on the Preprod catalog path that
      // readAssetOutcome expects when deparsing triggers.
      const expectedCatalog = projectTarget(
        filterCatalog(await readSplitCatalog(expected), allowPlacementRecord),
        [],
        new Set(),
        new Set(),
      );
      const targetRows = filterCatalog(
        await readSplitCatalog(target),
        allowPlacementRecord,
      );
      const present = required.filter((name) =>
        targetRows.some(
          (row) =>
            row.kind === "extension" &&
            row.schema === "public" &&
            row.name === name,
        ),
      );
      const targetCatalog = projectTarget(
        targetRows,
        expectedCatalog,
        extras,
        tolerated,
      );
      if (
        options?.allowMoveMarkerRunId &&
        matchesMoveMarker(targetCatalog, options.allowMoveMarkerRunId)
      ) {
        const index = targetCatalog.findIndex(isMainnetMarkerRow);
        targetMoveMarker =
          targetCatalog.splice(index, 1)[0]?.definition ?? null;
      }
      differences.push(
        ...compareCatalogs(targetCatalog, expectedCatalog),
        ...compareOutcome(
          await readAssetOutcome(target),
          referenceOutcome,
          "target",
        ),
        ...compareOutcome(
          await readAssetOutcome(expected),
          referenceOutcome,
          "expected",
        ),
      );

      const targetMainnet = filterCatalog(
        await readCatalog(target, ["mainnet"]),
        false,
      ).filter((row) => !targetMoveMarker || !isMainnetMarkerRow(row));
      const targetPreprod = filterCatalog(
        await readCatalog(target, ["preprod"]),
        false,
      );
      try {
        compareNetworks(targetMainnet, targetPreprod);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Network definitions differ";
        const split = message.indexOf(": ");
        const reason = split >= 0 ? message.slice(0, split) : message;
        const key = split >= 0 ? message.slice(split + 2) : "";
        const schema = reason === "Missing in Preprod" ? "preprod" : "mainnet";
        differences.push(diff("symmetry", schema, key, reason));
      }

      if (options?.dump) {
        const cmd = (options.dump.pgDump ?? process.env.PG_DUMP ?? "pg_dump")
          .trim()
          .split(/\s+/);
        if (!cmd[0]) throw new DriftError("pg_dump command is empty");
        const restrictKey = options.dump.restrictKey ?? DEFAULT_RESTRICT_KEY;
        if (!/^[A-Za-z0-9_-]+$/.test(restrictKey))
          throw new DriftError("Invalid pg_dump restrict key");
        const targetHref = parsePostgresUrl(options.dump.targetUrl, "target");
        const expectedHref = parsePostgresUrl(
          options.dump.expectedUrl,
          "expected",
        );
        const targetMajor = await readServerMajor(target);
        const expectedMajor = await readServerMajor(expected);
        // Both transactions stay open until the last dump has run, so every dump
        // reads the state the catalog rules read.
        const targetSnapshot = await exportSnapshot(target);
        const expectedSnapshot = await exportSnapshot(expected);

        for (const schema of DUMP_SCHEMAS) {
          // pg_dump fails when none of the named extensions exists. The catalog
          // rows already report each missing one.
          if (schema === "public" && !present.length) continue;
          const a = runPgDump(
            cmd,
            targetHref,
            schema,
            targetMajor,
            allowPlacementRecord,
            restrictKey,
            "target",
            targetSnapshot,
            required,
          );
          const b = runPgDump(
            cmd,
            expectedHref,
            schema,
            expectedMajor,
            allowPlacementRecord,
            restrictKey,
            "expected",
            expectedSnapshot,
            required,
          );
          const actual =
            schema === "mainnet" && targetMoveMarker
              ? stripMainnetMarker(a, targetMoveMarker)
              : a;
          if (!actual.equals(b))
            differences.push(
              diff("pg_dump", schema, schema, "schema dump differs"),
            );
        }
      }
    }
  } catch (error) {
    failed = true;
    if (error instanceof DriftError) throw error;
    throw new DriftError(`Drift check ${sqlState(error)}`);
  } finally {
    let rollbackError: unknown;
    for (const [open, db] of [
      [targetTx, target],
      [expectedTx, expected],
    ] as const) {
      if (!open) continue;
      try {
        await db.query("ROLLBACK");
      } catch (error) {
        rollbackError ??= error;
      }
    }
    if (!failed && rollbackError)
      throw new DriftError(`Drift check rollback ${sqlState(rollbackError)}`);
  }

  return { ok: differences.length === 0, differences };
}
