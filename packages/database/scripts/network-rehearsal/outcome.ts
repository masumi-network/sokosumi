import { isDeepStrictEqual } from "node:util";
import type { Client } from "pg";
import {
  digest,
  preprodCatalogPath,
  qualified,
  quote,
  RehearsalError,
} from "./catalog.js";

import { type MoveDelta, placementRecord } from "./record.js";

// Both the independent asset split and the mover read the same catalog fields.
const schemas = ["shared", "mainnet", "preprod", "public"];
const eq = "OPERATOR(pg_catalog.=)";
const columns = `WITH namespaces AS (
    SELECT oid, nspname FROM pg_catalog.pg_namespace WHERE nspname ${eq} ANY($1::pg_catalog.name[])
  ), types AS (
    SELECT t.oid, pg_catalog.format('%I.%I', n.nspname, t.typname) AS name
    FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid ${eq} t.typnamespace
  ), owner AS (
    SELECT datdba FROM pg_catalog.pg_database WHERE datname ${eq} pg_catalog.current_database()
  ), routines AS (
    SELECT pg_catalog.format('%I.%I(%s)', n.nspname, p.proname, pg_catalog.array_to_string(args.names, ',')) AS key,
      pg_catalog.jsonb_build_array(p.prokind, p.prosrc, p.probin, l.lanname, p.provolatile, p.proisstrict,
        p.prosecdef, p.proleakproof, p.proparallel, p.procost::pg_catalog.numeric, p.prorows::pg_catalog.numeric,
        p.prosupport::pg_catalog.oid, p.proconfig, p.proretset, ret.name,
        CASE WHEN p.proallargtypes IS NOT NULL THEN ARRAY(
          SELECT t.name FROM pg_catalog.unnest(p.proallargtypes) WITH ORDINALITY a(id, i)
          JOIN types t ON t.oid ${eq} a.id ORDER BY a.i) END,
        p.proargmodes, p.proargnames, p.prosqlbody IS NULL, p.proargdefaults IS NULL, p.proowner ${eq} owner.datdba,
        CASE WHEN p.proacl IS NULL THEN pg_catalog.to_jsonb('default'::pg_catalog.text) ELSE (
          SELECT pg_catalog.jsonb_agg(entry ORDER BY entry) FROM (
            SELECT pg_catalog.jsonb_build_array(
              CASE WHEN a.grantee ${eq} owner.datdba THEN 'owner' WHEN a.grantee ${eq} 0::pg_catalog.oid THEN 'public'
                ELSE pg_catalog.format('role:%s', pg_catalog.pg_get_userbyid(a.grantee)) END,
              CASE WHEN a.grantor ${eq} owner.datdba THEN 'owner' ELSE pg_catalog.format('role:%s', pg_catalog.pg_get_userbyid(a.grantor)) END,
              a.privilege_type, a.is_grantable) AS entry FROM pg_catalog.aclexplode(p.proacl) a) grants) END) AS value
    FROM pg_catalog.pg_proc p JOIN namespaces n ON n.oid ${eq} p.pronamespace
    JOIN pg_catalog.pg_language l ON l.oid ${eq} p.prolang JOIN types ret ON ret.oid ${eq} p.prorettype
    CROSS JOIN owner CROSS JOIN LATERAL (SELECT ARRAY(
      SELECT t.name FROM pg_catalog.unnest(p.proargtypes) WITH ORDINALITY a(id, i)
      JOIN types t ON t.oid ${eq} a.id ORDER BY a.i) AS names) args
    WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_depend d WHERE d.classid ${eq} 'pg_catalog.pg_proc'::pg_catalog.regclass
      AND d.objid ${eq} p.oid AND d.deptype ${eq} 'e')
  ), triggers AS (
    SELECT pg_catalog.format('%I.%I.%I', n.nspname, c.relname, g.tgname) AS key,
      pg_catalog.jsonb_build_array(pg_catalog.pg_get_triggerdef(g.oid), g.tgenabled) AS value
    FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_class c ON c.oid ${eq} g.tgrelid
    JOIN namespaces n ON n.oid ${eq} c.relnamespace WHERE NOT g.tgisinternal
  )`;
const definitions = `(SELECT pg_catalog.jsonb_object_agg(key,value) FROM routines) AS routines,
  (SELECT pg_catalog.jsonb_object_agg(key,value) FROM triggers) AS triggers`;

type CatalogValues = Record<
  "routines" | "triggers",
  Record<string, unknown> | null
>;

function hashes(values: CatalogValues) {
  function group(entries: Record<string, unknown> | null) {
    return Object.fromEntries(
      Object.keys(entries ?? {})
        .sort()
        .map((key) => [key, digest(JSON.stringify(entries![key]))]),
    );
  }
  return { routines: group(values.routines), triggers: group(values.triggers) };
}

export async function readAssetOutcome(db: Client) {
  const { rows } = await db.query<CatalogValues>(
    `${columns} SELECT ${definitions}`,
    [schemas],
  );
  return hashes(rows[0]);
}

export async function checkOutcome(
  db: Client,
  expected: { delta: MoveDelta; record: unknown; marker: string },
  indexes: string[],
) {
  const table = qualified(placementRecord.schema, placementRecord.name);
  const {
    rows: [row],
  } = await db.query<
    CatalogValues & {
      path: string;
      relkind: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      policies: number;
      records: { delta: unknown }[] | null;
      marker: string | null;
      index: string | null;
      event: string | null;
      cursor: string | null;
    }
  >(
    `${columns} SELECT ${definitions},
    pg_catalog.current_setting('search_path') AS path, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
    (SELECT pg_catalog.count(*)::pg_catalog.int4 FROM pg_catalog.pg_policy p WHERE p.polrelid ${eq} c.oid) AS policies,
    (SELECT pg_catalog.jsonb_agg(payload) FROM ONLY ${table}) AS records,
    (SELECT d.description FROM pg_catalog.pg_description d JOIN namespaces n ON n.oid ${eq} d.objoid
      WHERE d.classoid ${eq} 'pg_catalog.pg_namespace'::pg_catalog.regclass AND d.objsubid ${eq} 0 AND n.nspname ${eq} 'mainnet') AS marker,
    (SELECT c.relname FROM pg_catalog.pg_class c JOIN namespaces n ON n.oid ${eq} c.relnamespace
      WHERE n.nspname ${eq} 'shared' AND (c.relkind ${eq} 'i' OR c.relkind ${eq} 'I')
        AND c.relname ${eq} ANY($2::pg_catalog.name[]) ORDER BY c.relname LIMIT 1) AS index,
    (SELECT evtname FROM pg_catalog.pg_event_trigger WHERE evtenabled OPERATOR(pg_catalog.<>) 'D' ORDER BY evtname LIMIT 1) AS event,
    (SELECT name FROM pg_catalog.pg_cursors WHERE is_holdable ORDER BY name LIMIT 1) AS cursor
    FROM pg_catalog.pg_class c WHERE c.oid ${eq} '${table}'::pg_catalog.regclass`,
    [schemas, indexes],
  );
  if (row.path !== preprodCatalogPath.join(", "))
    throw new RehearsalError("Unexpected search path.");
  if (row.relkind !== "r")
    throw new RehearsalError(
      "Placement record relation kind must be an ordinary table.",
    );
  if (row.relrowsecurity !== false)
    throw new RehearsalError("Placement record row security must be disabled.");
  if (row.relforcerowsecurity !== false)
    throw new RehearsalError(
      "Placement record forced row security must be disabled.",
    );
  if (row.policies !== 0)
    throw new RehearsalError("Placement record policies must be absent.");
  if (row.event)
    throw new RehearsalError(
      `Check event triggers: Enabled event trigger ${quote(row.event)}.`,
    );
  if (row.cursor)
    throw new RehearsalError(`Open holdable cursor ${quote(row.cursor)}.`);
  const { default: reference } = await import("./split-outcome.json", {
    with: { type: "json" },
  });
  const actual = hashes(row);
  for (const group of ["routines", "triggers"] as const) {
    const wanted: Record<string, string> = reference[group];
    for (const key of new Set([
      ...Object.keys(wanted),
      ...Object.keys(actual[group]),
    ])) {
      if (wanted[key] !== actual[group][key])
        throw new RehearsalError(`Split outcome differs for ${group}: ${key}.`);
    }
  }
  if (row.index)
    throw new RehearsalError(`Unexpected legacy index ${quote(row.index)}.`);
  if (
    !isDeepStrictEqual(row.records, [expected.record]) ||
    !isDeepStrictEqual(row.records?.[0]?.delta, expected.delta)
  )
    throw new RehearsalError("Placement record differs from the move.");
  if (row.marker !== expected.marker)
    throw new RehearsalError("Move marker differs from the move.");
}
