import type { Client } from "pg";
import { mainnetCatalogPath, qualified, RehearsalError } from "./catalog.js";
import type { Destination } from "./destination.js";
import { type CursorRename, networkCursorKeys } from "./keys.js";
import {
  MEMBERS,
  type Namespaces,
  placementSchemas,
  settled,
} from "./placement.js";

const name = "sokosumi_network_placement";
export const placementRecord = { schema: "public", name } as const;
const table = qualified(placementRecord.schema, name);
const roles = placementSchemas.filter((schema) => schema !== "public");
type Role = (typeof roles)[number];
type Receipt = "pending" | "resolved on move" | "applied on empty";
type Target = Pick<Destination, "endpointDigest">;

interface Bindings {
  databaseName: string;
  databaseOid: string;
  endpointDigest: string;
  namespaces: Namespaces;
  anchorOid: string;
  ledgerOid: string;
  membership: Namespaces;
}
export interface MoveDelta {
  keys: CursorRename[];
  path: readonly string[];
  quoting: "on" | "off";
  functions: { schema: string; signature: string; previous: string | null }[];
  indexes: {
    schema: string;
    table: string;
    name: string;
    definition: string;
  }[];
}
interface Format1 {
  format: 1;
  revision: string;
  origin: "move" | "empty";
  runId: string;
  bindings: Bindings;
  receipts: Record<Role, Receipt>;
  delta: MoveDelta;
}

type OldPublic = { state: "old-public" };
const sources = new WeakMap<
  OldPublic,
  { db: Client; xid: string; endpoint: string }
>();
export type RecordState =
  | OldPublic
  | { state: "unrecorded-split" }
  | { state: "invalid"; check: string }
  | { state: "pending" | "ready"; record: Format1 };

const invalid = (check: string) => ({ state: "invalid", check }) as const;
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// An explicit type for every key makes both missing checks and extra input fields visible.
type Checks<T> = { [K in keyof T]-?: (value: unknown) => boolean };
function matches<T>(v: unknown, checks: Checks<T>): v is T {
  return (
    object(v) &&
    Object.keys(v).length === Object.keys(checks).length &&
    (Object.keys(checks) as (keyof T & string)[]).every(
      (k) => Object.hasOwn(v, k) && checks[k](v[k]),
    )
  );
}
const string = (v: unknown) => typeof v === "string" && v.length > 0;
const oid = (v: unknown) => typeof v === "string" && /^[1-9][0-9]*$/.test(v);
const hash = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
function schemaMap(
  v: unknown,
  check: (v: unknown) => boolean,
): v is Namespaces {
  return (
    object(v) &&
    Object.keys(v).length === placementSchemas.length &&
    placementSchemas.every((k) => Object.hasOwn(v, k) && check(v[k]))
  );
}
const bindingChecks: Checks<Bindings> = {
  databaseName: string,
  databaseOid: oid,
  endpointDigest: hash,
  namespaces: (v) => schemaMap(v, oid),
  anchorOid: oid,
  ledgerOid: oid,
  membership: (v) => schemaMap(v, (h) => h === "" || hash(h)),
};
const functionFields: Checks<MoveDelta["functions"][number]> = {
  schema: (v) => roles.some((role) => role === v),
  signature: string,
  previous: (v) => v === null || string(v),
};
const indexFields: Checks<MoveDelta["indexes"][number]> = {
  schema: (v) => v === "shared",
  table: string,
  name: string,
  definition: string,
};
const md5 = (v: unknown) => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
const cursorFields: Checks<CursorRename> = {
  from: (v) =>
    typeof v === "string" && v.length > 0 && !/^(mainnet|preprod):/.test(v),
  to: string,
  before: md5,
  after: md5,
};
const deltaFields: Checks<MoveDelta> = {
  keys: (v) =>
    Array.isArray(v) &&
    v.length <= networkCursorKeys.length &&
    v.every((k) => matches(k, cursorFields) && k.to === `mainnet:${k.from}`) &&
    new Set(v.map((k) => k.from)).size === v.length,
  path: (v) =>
    Array.isArray(v) &&
    v.length === mainnetCatalogPath.length &&
    mainnetCatalogPath.every((name, i) => v[i] === name),
  quoting: (v) => v === "on" || v === "off",
  functions: (v) =>
    Array.isArray(v) &&
    v.every(
      (entry) =>
        matches(entry, functionFields) &&
        (entry.schema === "preprod") === (entry.previous === null),
    ),
  indexes: (v) =>
    Array.isArray(v) && v.every((entry) => matches(entry, indexFields)),
};
const fields: Checks<Format1> = {
  format: (v) => v === 1,
  revision: (v) => typeof v === "string" && /^(0|[1-9][0-9]*)$/.test(v),
  origin: (v) => v === "move" || v === "empty",
  runId: string,
  bindings: (v) => matches(v, bindingChecks),
  receipts: (v) =>
    object(v) &&
    Object.keys(v).length === roles.length &&
    roles.every((k) =>
      ["pending", "resolved on move", "applied on empty"].some(
        (r) => v[k] === r,
      ),
    ),
  delta: (v) => matches(v, deltaFields),
};

// The generated constant and its immediate primary key enforce one row. Deparse
// the stored constant with no relation OID: the expression needs no catalog name lookup.
const shape = `
c.relkind = 'r' AND c.relpersistence = 'p' AND c.relowner = d.datdba
AND NOT (c.relrowsecurity OR c.relforcerowsecurity OR c.relispartition)
AND NOT EXISTS (SELECT FROM pg_catalog.pg_inherits i WHERE c.oid IN (i.inhparent,i.inhrelid))
AND NOT EXISTS (SELECT FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid)
AND NOT EXISTS (SELECT FROM pg_catalog.pg_rewrite r WHERE r.ev_class=c.oid)
AND NOT EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) g WHERE g.grantee <> d.datdba)
AND NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a,
  LATERAL pg_catalog.aclexplode(a.attacl) g WHERE a.attrelid=c.oid AND g.grantee <> d.datdba)
AND (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(a.attname,a.atttypid::pg_catalog.int4,
  a.attnotnull,a.attgenerated,a.attidentity,a.atthasdef,a.atttypmod) ORDER BY a.attname COLLATE pg_catalog."C")
  FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)
  = pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_array('payload','pg_catalog.jsonb'::pg_catalog.regtype::pg_catalog.int4,true,'','',false,-1),
    pg_catalog.jsonb_build_array('revision','pg_catalog.int8'::pg_catalog.regtype::pg_catalog.int4,true,'','',false,-1),
    pg_catalog.jsonb_build_array('singleton','pg_catalog.bool'::pg_catalog.regtype::pg_catalog.int4,true,'s','',true,-1))
AND EXISTS (SELECT FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_attrdef f ON f.adrelid=a.attrelid AND f.adnum=a.attnum
  JOIN pg_catalog.pg_constraint k ON k.conrelid=a.attrelid AND k.conkey=ARRAY[a.attnum]
  JOIN pg_catalog.pg_index i ON i.indexrelid=k.conindid
  WHERE a.attrelid=c.oid AND a.attname='singleton' AND k.contype='p'
    AND k.convalidated AND NOT k.condeferrable AND i.indisvalid AND i.indisready AND i.indislive
    AND CASE WHEN EXISTS (SELECT FROM pg_catalog.pg_depend dep
      WHERE dep.classid='pg_catalog.pg_attrdef'::pg_catalog.regclass AND dep.objid=f.oid AND dep.deptype='n')
      THEN false ELSE pg_catalog.pg_get_expr(f.adbin, 0)='true' END)
AND NOT EXISTS (SELECT FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.contype NOT IN ('p','n'))`;

interface Snapshot {
  xid: string | null;
  named: number;
  shape: boolean | null;
  live: Bindings;
  entries: { revision: string; payload: unknown }[] | null;
}

// PostgreSQL resolves FROM names at parse time. A catalog-only read chooses whether the
// table can be named. Every fact used for an affirmative verdict is read together below.
function snapshotSQL(readRows: boolean) {
  return `
    WITH ns AS MATERIALIZED (
      SELECT n.nspname, n.oid, ${MEMBERS("n.oid")} AS hash FROM pg_catalog.pg_namespace n
      WHERE n.nspname=ANY($1::pg_catalog.text[])
    ), named AS MATERIALIZED (
      SELECT c.* FROM pg_catalog.pg_class c WHERE c.relname=$2
    ), facts AS MATERIALIZED (
    SELECT (CASE WHEN c.oid IS NULL AND (SELECT pg_catalog.count(*) FROM ns)=1
        AND EXISTS (SELECT FROM ns WHERE nspname='public') THEN pg_catalog.pg_current_xact_id()::pg_catalog.text END) AS xid,
      (SELECT pg_catalog.count(*)::pg_catalog.int4 FROM named) AS named,
      (${shape}) AS shape,
      pg_catalog.jsonb_build_object(
        'databaseName',d.datname,'databaseOid',d.oid::pg_catalog.text,'endpointDigest',$3::pg_catalog.text,
        'anchorOid',c.oid::pg_catalog.text,'ledgerOid',(SELECT l.oid::pg_catalog.text FROM pg_catalog.pg_class l
          JOIN ns ON ns.oid=l.relnamespace WHERE ns.nspname='public' AND l.relname='_prisma_migrations' AND l.relkind='r'),
        'namespaces',(SELECT pg_catalog.jsonb_object_agg(nspname,oid::pg_catalog.text) FROM ns),
        'membership',(SELECT pg_catalog.jsonb_object_agg(nspname,coalesce(hash,'')) FROM ns)
      ) AS live
    FROM pg_catalog.pg_database d LEFT JOIN named c ON c.relnamespace=(SELECT oid FROM ns WHERE nspname='public')
    WHERE d.datname=pg_catalog.current_database())
    SELECT facts.*, ${
      readRows
        ? `CASE WHEN shape AND named=1 THEN (
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('revision',r.revision::pg_catalog.text,'payload',r.payload))
      FROM ONLY ${table} r) END`
        : "NULL"
    } AS entries FROM facts`;
}

const args = (target: Target) => [
  placementSchemas,
  name,
  target.endpointDigest,
];
async function snapshot(db: Client, target: Target, readRows: boolean) {
  return (await db.query<Snapshot>(snapshotSQL(readRows), args(target)))
    .rows[0];
}

function layout(
  s: Snapshot,
  db: Client,
  target: Target,
): RecordState | undefined {
  if (s.named) {
    if (s.named !== 1 || !s.shape) return invalid("record table shape");
    return;
  }
  if (s.xid) {
    const initial: OldPublic = { state: "old-public" };
    sources.set(initial, { db, xid: s.xid, endpoint: target.endpointDigest });
    return initial;
  }
  if (roles.every((k) => s.live.namespaces?.[k]))
    return { state: "unrecorded-split" };
  return invalid("placement schemas incomplete");
}

function bindingDifference(stored: Bindings, live: Bindings) {
  for (const k of Object.keys(bindingChecks) as (keyof Bindings)[]) {
    if (k === "membership" || k === "namespaces") {
      for (const schema of placementSchemas)
        if (stored[k][schema] !== live[k]?.[schema]) return `${k}.${schema}`;
    } else if (stored[k] !== live[k]) return k;
  }
}

/** Call inside READ COMMITTED after lockSchemas for the namespaces the caller uses. */
export async function readPlacement(
  db: Client,
  target: Target,
): Promise<RecordState> {
  if (db.getTransactionStatus() !== "T")
    throw new RehearsalError("Placement reads require a transaction.");
  await settled(db);
  let access = "record catalog unreadable";
  await db.query("SAVEPOINT placement_read");
  try {
    let verdict = layout(await snapshot(db, target, false), db, target);
    if (!verdict) {
      access = "record row unreadable";
      verdict = recorded(await snapshot(db, target, true), db, target);
    }
    await db.query("RELEASE SAVEPOINT placement_read");
    return verdict;
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT placement_read");
    await db.query("RELEASE SAVEPOINT placement_read");
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "42501") return invalid(access);
      if (["42P01", "42703", "42809"].some((code) => code === error.code))
        return invalid("record table shape");
    }
    throw error;
  }
}

function recorded(s: Snapshot, db: Client, target: Target): RecordState {
  const changed = layout(s, db, target);
  if (changed) return changed;
  if (s.entries?.length !== 1) return invalid("record row count");
  const { payload, revision } = s.entries[0];
  if (!matches(payload, fields) || payload.revision !== revision)
    return invalid("record format");
  const difference = bindingDifference(payload.bindings, s.live);
  if (difference) return invalid(`binding ${difference}`);
  return {
    state: roles.some((k) => payload.receipts[k] === "pending")
      ? "pending"
      : "ready",
    record: payload,
  };
}

/** The move presents its old-public proof from before placing the schemas in this transaction. */
export async function createRecord(
  db: Client,
  target: Target,
  previous: RecordState,
  runId: string,
  delta: MoveDelta,
) {
  await settled(db);
  const source =
    previous.state === "old-public" ? sources.get(previous) : undefined;
  const before = await snapshot(db, target, false);
  if (
    source?.db !== db ||
    source.endpoint !== target.endpointDigest ||
    before.named ||
    !roles.every((k) => before.live.namespaces?.[k]) ||
    !(
      await db.query(
        "SELECT pg_catalog.pg_current_xact_id()::pg_catalog.text = $1 AS same",
        [source.xid],
      )
    ).rows[0].same
  )
    throw new RehearsalError(
      "Placement creation requires the move's old-public transaction.",
    );
  await db.query("SAVEPOINT placement_create");
  try {
    await db.query(`CREATE TABLE ${table} (
    singleton pg_catalog.bool GENERATED ALWAYS AS (true) STORED PRIMARY KEY,
    revision pg_catalog.int8 NOT NULL, payload pg_catalog.jsonb NOT NULL)`);
    const row: Omit<Format1, "bindings"> = {
      format: 1,
      revision: "0",
      origin: "move",
      runId,
      receipts: { shared: "pending", mainnet: "pending", preprod: "pending" },
      delta,
    };
    const { rows } = await db.query<{ payload: unknown }>(
      `
      WITH proof AS (${snapshotSQL(false)})
      INSERT INTO ${table} (revision, payload)
      SELECT 0, $4::pg_catalog.jsonb || pg_catalog.jsonb_build_object('bindings', live)
      FROM proof WHERE named = 1 AND shape RETURNING payload`,
      [...args(target), row],
    );
    if (!rows.length)
      throw new RehearsalError("Created placement table has an invalid shape.");
    if (!matches(rows[0].payload, fields))
      throw new RehearsalError(
        "Placement creation requires complete bindings.",
      );
    await db.query("RELEASE SAVEPOINT placement_create");
    return rows[0].payload;
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT placement_create");
    await db.query("RELEASE SAVEPOINT placement_create");
    throw error;
  }
}

/** After a conflict, end the caller's transaction promptly to release its locks. */
export async function advance(
  db: Client,
  revision: string,
  next: { destination: Target; receipts: Format1["receipts"] },
) {
  const state = await readPlacement(db, next.destination);
  if (state.state !== "pending" && state.state !== "ready")
    throw new RehearsalError("A bound placement record is required.");
  if (state.record.revision !== revision) return "conflict";
  if (!fields.receipts(next.receipts))
    throw new RehearsalError("Three placement receipts are required.");
  if (revision === "9223372036854775807")
    throw new RehearsalError(
      "Placement revision has reached the bigint maximum.",
    );
  const { rows } = await db.query<{ transaction_read_only: string }>(
    "SHOW transaction_read_only",
  );
  if (rows[0].transaction_read_only !== "off")
    throw new RehearsalError(
      "Placement advances require a writable transaction.",
    );
  // The writer rechecks the shape, all live bindings and the row it validated
  // in the UPDATE's snapshot. PostgreSQL rechecks the target revision after a wait.
  const current = state.record;
  const {
    rows: [proof],
  } = await db.query<Snapshot & { advanced: boolean }>(
    `
    WITH proof AS MATERIALIZED (${snapshotSQL(true)}), updated AS (
      UPDATE ${table} SET revision=revision+1,
        payload=payload || pg_catalog.jsonb_build_object('revision',(revision+1)::pg_catalog.text,'receipts',$5::pg_catalog.jsonb)
      FROM proof WHERE revision=$4 AND proof.shape AND proof.named=1
        AND proof.live=$6::pg_catalog.jsonb AND proof.entries=$7::pg_catalog.jsonb
      RETURNING revision)
    SELECT proof.*, EXISTS (SELECT FROM updated) AS advanced FROM proof`,
    [
      ...args(next.destination),
      revision,
      next.receipts,
      current.bindings,
      JSON.stringify([{ revision: current.revision, payload: current }]),
    ],
  );
  if (proof.advanced) return "advanced";
  const result = recorded(proof, db, next.destination);
  if (result.state !== "pending" && result.state !== "ready")
    throw new RehearsalError("A bound placement record is required.");
  return "conflict";
}
