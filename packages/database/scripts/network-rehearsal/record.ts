import { isDeepStrictEqual } from "node:util";
import type { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import {
  mainnetCatalogPath,
  qualified,
  quote,
  RehearsalError,
  sqlState,
} from "./catalog.js";
import type { Destination } from "./destination.js";
import {
  compareEmptyCatalog,
  listCatalogs,
  readCatalogSnapshot,
  readTemplateCatalog,
  serverEndpoint,
} from "./empty-catalog.js";
import { type CursorRename, networkCursorKeys } from "./keys.js";
import {
  isValidOutsideWitness,
  type OutsideSurfaceWitness,
} from "./outside-surface.js";
import {
  boundCounts,
  inventory,
  type LockMode,
  lockRelations,
  lockSchemas,
  MEMBERS,
  type Namespaces,
  type PlacementSchema,
  placementSchemas,
  settled,
} from "./placement.js";

const name = "sokosumi_network_placement";
export const placementRecord = { schema: "public", name } as const;
const table = qualified(placementRecord.schema, name);
const roles = placementSchemas.filter((schema) => schema !== "public");
export type Role = (typeof roles)[number];
type Receipt = "pending" | "resolved on move" | "applied on empty";
type Target = Pick<Destination, "endpointDigest">;

export interface Step {
  destination: Target;
  runId: string;
  role: Role;
}
type Member = [string, string];
interface Checkpoint extends Omit<Step, "destination"> {
  artifact: string;
  ledger: string;
  members: Member[];
}
type LedgerOids = Record<Role, string | null>;
export interface Bindings {
  databaseName: string;
  databaseOid: string;
  endpointDigest: string;
  namespaces: Namespaces;
  anchorOid: string;
  ledgerOid: string | null;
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
interface Format1Base {
  format: 1;
  revision: string;
  runId: string;
  receipts: Record<Role, Receipt>;
  checkpoint: Checkpoint | null;
  splitLedgerOids?: LedgerOids;
}
export type Format1 =
  | (Format1Base & {
      origin: "move";
      bindings: Bindings & { ledgerOid: string };
      delta: MoveDelta;
      outside?: OutsideSurfaceWitness;
    })
  | (Format1Base & {
      origin: "empty";
      bindings: Bindings & { ledgerOid: null };
      delta: null;
    });
type Format1Fields = Omit<Format1Base, "splitLedgerOids"> & {
  origin: "move" | "empty";
  bindings: Bindings;
  delta: MoveDelta | null;
  outside?: OutsideSurfaceWitness;
};

type OldPublic = { state: "old-public" };
type EmptyToken = { state: "empty-bootstrap" };
const sources = new WeakMap<
  OldPublic | EmptyToken,
  { db: Client; xid: string; endpoint: string; origin: "move" | "empty" }
>();
export type RecordState =
  | OldPublic
  | { state: "unrecorded-split" }
  | { state: "invalid"; check: string }
  | { state: "step"; record: Format1; role: Role }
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
  ledgerOid: (v) => v === null || oid(v),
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
const checkpointFields: Checks<Checkpoint> = {
  runId: string,
  role: (v) => roles.some((r) => r === v),
  artifact: hash,
  ledger: hash,
  members: (v) =>
    Array.isArray(v) &&
    v.every(
      (m) => Array.isArray(m) && m.length === 2 && string(m[0]) && oid(m[1]),
    ) &&
    new Set(v.map(([name]) => name)).size === v.length &&
    new Set(v.map(([, id]) => id)).size === v.length,
};
const fields: Checks<Omit<Format1Fields, "outside">> = {
  checkpoint: (v) => v === null || matches(v, checkpointFields),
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
  delta: (v) => v === null || matches(v, deltaFields),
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
    sources.set(initial, {
      db,
      xid: s.xid,
      endpoint: target.endpointDigest,
      origin: "move",
    });
    return initial;
  }
  if (roles.every((k) => s.live.namespaces?.[k]))
    return { state: "unrecorded-split" };
  return invalid("placement schemas incomplete");
}

function bindingDifference(stored: Bindings, live: Bindings, open?: Role) {
  for (const k of Object.keys(bindingChecks) as (keyof Bindings)[]) {
    if (k === "membership" || k === "namespaces") {
      for (const schema of placementSchemas)
        if (
          !(k === "membership" && schema === open) &&
          stored[k][schema] !== live[k]?.[schema]
        )
          return `${k}.${schema}`;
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
      const row = await snapshot(db, target, true);
      verdict = recorded(
        row.entries?.some((e) => e.revision !== "0")
          ? await stepProof(db, target, null)
          : row,
        db,
        target,
      );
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

export function boundPlacement(state: RecordState) {
  if (
    state.state === "pending" ||
    state.state === "ready" ||
    state.state === "step"
  )
    return state;
  throw new RehearsalError(
    state.state === "invalid" ? state.check : state.state,
  );
}

function validOrigin(record: Format1Fields): record is Format1 {
  const empty = record.origin === "empty";
  return (
    (record.delta === null) === empty &&
    (record.bindings.ledgerOid === null) === empty &&
    (!Object.hasOwn(record, "outside") || !empty)
  );
}

// Revision zero has no proved split ledgers. The first transition records their OIDs with membership.
function validRecord(payload: unknown, revision: string): payload is Format1 {
  const hasOutside = object(payload) && Object.hasOwn(payload, "outside");
  const baseFields: Checks<Format1Fields> = hasOutside
    ? { ...fields, outside: isValidOutsideWitness }
    : (fields as Checks<Format1Fields>);
  if (revision === "0") {
    return (
      matches(payload, baseFields) &&
      payload.checkpoint === null &&
      validOrigin(payload)
    );
  }
  return (
    matches<Format1Fields & { splitLedgerOids: LedgerOids }>(payload, {
      ...baseFields,
      splitLedgerOids: (v) =>
        object(v) &&
        Object.keys(v).length === roles.length &&
        roles.every((k) => v[k] === null || oid(v[k])),
    }) && validOrigin(payload)
  );
}

function recorded(
  s: Snapshot & { ledgers?: LedgerOids; membersAgree?: boolean },
  db: Client,
  target: Target,
): RecordState {
  const changed = layout(s, db, target);
  if (changed) return changed;
  if (s.entries?.length !== 1) return invalid("record row count");
  const { payload, revision } = s.entries[0];
  if (
    !validRecord(payload, revision) ||
    payload.revision !== revision ||
    (payload.checkpoint && !s.membersAgree)
  )
    return invalid("record format");
  const ledgerOids = payload.splitLedgerOids;
  for (const role of roles) {
    if (
      ledgerOids &&
      ledgerOids[role] !== s.ledgers?.[role] &&
      !(
        ledgerOids[role] === null &&
        payload.checkpoint?.role === role &&
        payload.bindings.membership[role] !== s.live.membership[role]
      )
    )
      return invalid(`binding splitLedgerOids.${role}`);
  }
  const role = payload.checkpoint?.role;
  const difference = bindingDifference(payload.bindings, s.live, role);
  if (difference) return invalid(`binding ${difference}`);
  if (role && payload.bindings.membership[role] !== s.live.membership[role])
    return { state: "step", role, record: payload };
  return {
    state: roles.some((k) => payload.receipts[k] === "pending")
      ? "pending"
      : "ready",
    record: payload,
  };
}

export async function createCanonicalSchemas(db: Client) {
  for (const schema of roles) {
    await db.query(
      `CREATE SCHEMA ${quote(schema)} AUTHORIZATION pg_database_owner`,
    );
    await db.query(`GRANT USAGE ON SCHEMA ${quote(schema)} TO PUBLIC`);
  }
}

async function insertRecord(
  db: Client,
  target: Target,
  source:
    | { db: Client; xid: string; endpoint: string; origin: "move" | "empty" }
    | undefined,
  runId: string,
  delta: MoveDelta | null,
  outside?: OutsideSurfaceWitness,
): Promise<Format1> {
  await settled(db);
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
      source?.origin === "empty"
        ? "Placement creation requires the bootstrap's empty-database transaction."
        : "Placement creation requires the move's old-public transaction.",
    );
  await db.query("SAVEPOINT placement_create");
  try {
    await db.query(`CREATE TABLE ${table} (
    singleton pg_catalog.bool GENERATED ALWAYS AS (true) STORED PRIMARY KEY,
    revision pg_catalog.int8 NOT NULL, payload pg_catalog.jsonb NOT NULL)`);
    const row = {
      format: 1 as const,
      revision: "0",
      origin: source.origin,
      checkpoint: null,
      runId,
      receipts: { shared: "pending", mainnet: "pending", preprod: "pending" },
      delta,
      ...(outside !== undefined && { outside }),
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
    if (!validRecord(rows[0].payload, "0"))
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

/** The move presents its old-public proof from before placing the schemas in this transaction. */
export async function createRecord(
  db: Client,
  target: Target,
  previous: RecordState,
  runId: string,
  delta: MoveDelta,
  outside?: OutsideSurfaceWitness,
) {
  const source =
    previous.state === "old-public" ? sources.get(previous) : undefined;
  return insertRecord(
    db,
    target,
    source?.origin === "move" ? source : undefined,
    runId,
    delta,
    outside,
  );
}

/** On the placement session (withPlacement's db), outside a transaction. */
export async function bootstrapEmpty(
  db: Client,
  target: Target,
  template: Pick<Destination, "pgConfig" | "endpointDigest">,
  runId: string,
): Promise<Format1> {
  await requirePlacementSession(db);
  if (db.getTransactionStatus() !== "I")
    throw new RehearsalError("Empty bootstrap requires an idle session.");
  if (!string(runId))
    throw new RehearsalError("Empty bootstrap requires a runId.");
  const targetEndpoint = serverEndpoint(db);
  if (
    target.endpointDigest !== template.endpointDigest ||
    targetEndpoint !== target.endpointDigest ||
    targetEndpoint !== serverEndpoint(template.pgConfig)
  )
    throw new RehearsalError("Template is not a clean twin: endpoint differs.");
  const reference = await readTemplateCatalog(template);
  const endpoints = { target: targetEndpoint, template: reference.endpoint };
  let record: Format1;
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL row_security = off");
    // requirePlacementSession verified search_path is pg_catalog before reusing placement.ts/record.ts SQL fragments.
    await settled(db);
    await lockSchemas(db, undefined, ["public"]);
    const catalogs = await listCatalogs(db);
    const before = await readCatalogSnapshot(db, catalogs, {
      includeXid: true,
    });
    compareEmptyCatalog(before, reference.snapshot, endpoints);
    if (!before.xid)
      throw new RehearsalError("Empty bootstrap requires a transaction id.");
    const token: EmptyToken = { state: "empty-bootstrap" };
    sources.set(token, {
      db,
      xid: before.xid,
      endpoint: target.endpointDigest,
      origin: "empty",
    });
    await createCanonicalSchemas(db);
    record = await insertRecord(db, target, sources.get(token), runId, null);
    const after = await readCatalogSnapshot(db, catalogs, {
      roots: { schemas: roles, recordOid: record.bindings.anchorOid },
    });
    compareEmptyCatalog(after, reference.snapshot, endpoints);
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    if (error instanceof RehearsalError) throw error;
    throw new RehearsalError(`Empty bootstrap failed: ${sqlState(error)}.`);
  }
  await db.query("COMMIT");
  return record;
}

export const placementLockWitness = `SELECT FROM pg_catalog.pg_locks
  WHERE locktype OPERATOR(pg_catalog.=) 'advisory'
  AND database OPERATOR(pg_catalog.=) (SELECT oid FROM pg_catalog.pg_database WHERE datname OPERATOR(pg_catalog.=) pg_catalog.current_database())
  AND (classid,objid,objsubid) OPERATOR(pg_catalog.=) (40,45,2)
  AND pid OPERATOR(pg_catalog.=) pg_catalog.pg_backend_pid()
  AND mode OPERATOR(pg_catalog.=) 'ExclusiveLock' AND granted`;

export async function requirePlacementSession(db: Client) {
  const { rowCount } = await db.query(`${placementLockWitness}
    AND pg_catalog.current_setting('search_path') OPERATOR(pg_catalog.=) 'pg_catalog'`);
  if (!rowCount)
    throw new RehearsalError("Placement lock and catalog path required.");
}

async function stepProof(db: Client, target: Target, role: Role | null) {
  const { rows } = await db.query<
    Snapshot & {
      members: Member[];
      ledgers: LedgerOids;
      membersAgree: boolean;
      safe: boolean;
    }
  >(
    `SELECT p.*, coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(c.relname,c.oid::pg_catalog.text)
      ORDER BY c.relname COLLATE pg_catalog."C") FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
      WHERE n.nspname OPERATOR(pg_catalog.=) $4 AND c.relkind OPERATOR(pg_catalog.=) ANY('{r,p}'::pg_catalog."char"[])), '[]'::pg_catalog.jsonb) AS members,
      (CASE WHEN (p.entries OPERATOR(pg_catalog.#>) '{0,payload,checkpoint,members}') OPERATOR(pg_catalog.=) '[]'::pg_catalog.jsonb THEN ''
        ELSE pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p.entries OPERATOR(pg_catalog.#>>) '{0,payload,checkpoint,members}','UTF8')),'hex') END)
        OPERATOR(pg_catalog.=) ((p.entries OPERATOR(pg_catalog.#>) '{0,payload,bindings,membership}')
          OPERATOR(pg_catalog.->>) (p.entries OPERATOR(pg_catalog.#>>) '{0,payload,checkpoint,role}')) AS "membersAgree",
      (SELECT pg_catalog.jsonb_object_agg(n.nspname,c.oid::pg_catalog.text) FROM pg_catalog.pg_namespace n
        LEFT JOIN pg_catalog.pg_class c ON c.relnamespace OPERATOR(pg_catalog.=) n.oid
          AND c.relname OPERATOR(pg_catalog.=) '_prisma_migrations' AND c.relkind OPERATOR(pg_catalog.=) 'r'
        WHERE n.nspname OPERATOR(pg_catalog.=) ANY($1::pg_catalog.text[]) AND n.nspname OPERATOR(pg_catalog.<>) 'public') AS ledgers,
      NOT EXISTS (SELECT FROM pg_catalog.pg_index i WHERE i.indrelid OPERATOR(pg_catalog.=) (p.live OPERATOR(pg_catalog.->>) 'anchorOid')::pg_catalog.oid
        AND NOT i.indisprimary) AS safe FROM (${snapshotSQL(true)}) p`,
    [...args(target), role],
  );
  return rows[0];
}

export async function lockPauseTable(
  db: Client,
  bindings: Pick<Bindings, "namespaces" | "membership">,
  mode: LockMode,
) {
  await requirePlacementSession(db);
  if (db.getTransactionStatus() !== "T")
    throw new RehearsalError("Pause check requires a transaction.");
  if (!bindings?.namespaces?.shared || !bindings.membership?.shared)
    throw new RehearsalError("Recorded shared bindings required.");
  await lockSchemas(db, bindings.namespaces, ["shared"]);
  const relations = await inventory(db, [
    { schema: "shared", name: "sync_metadata" },
  ]);
  const [locked] = await lockRelations(db, relations, mode);
  if (locked.members !== bindings.membership.shared)
    throw new RehearsalError("Pause table membership differs.");
  const columns = await db.query(
    `SELECT FROM pg_catalog.pg_attribute
    WHERE attrelid OPERATOR(pg_catalog.=) $1::pg_catalog.oid AND NOT attisdropped
      AND attname OPERATOR(pg_catalog.=) ANY(ARRAY['key','cursorId']::pg_catalog.name[])
      AND atttypid OPERATOR(pg_catalog.=) 'pg_catalog.text'::pg_catalog.regtype AND attcollation OPERATOR(pg_catalog.=) 'pg_catalog."default"'::pg_catalog.regcollation`,
    [locked.oid],
  );
  if (columns.rowCount !== 2)
    throw new RehearsalError(
      "Pause columns must be text with default collation.",
    );
  return locked;
}

async function prepareRecordWrite(
  db: Client,
  target: Target,
  role: Role | null,
  schemas: readonly PlacementSchema[] = ["public"],
) {
  await requirePlacementSession(db);
  if (db.getTransactionStatus() !== "T")
    throw new RehearsalError("Placement advances require a transaction.");
  await settled(db);
  if (
    (await db.query("SHOW transaction_read_only")).rows[0]
      .transaction_read_only !== "off"
  )
    throw new RehearsalError(
      "Placement advances require a writable transaction.",
    );
  const initial = layout(await snapshot(db, target, false), db, target);
  if (initial)
    throw new RehearsalError(
      initial.state === "invalid" ? initial.check : initial.state,
    );
  await lockSchemas(db, undefined, schemas);
  await db.query(`LOCK TABLE ONLY ${table} IN SHARE ROW EXCLUSIVE MODE`);
  return stepProof(db, target, role);
}

async function writeProvenUpdate(
  db: Client,
  target: Target,
  revision: string,
  current: Format1,
  first: Pick<Snapshot, "live" | "entries">,
) {
  const priorPayload = first.entries?.[0]?.payload;
  const priorHasOutside =
    object(priorPayload) && Object.hasOwn(priorPayload, "outside");
  const nextHasOutside = Object.hasOwn(current, "outside");
  if (
    priorHasOutside !== nextHasOutside ||
    (priorHasOutside &&
      !isDeepStrictEqual(
        priorPayload.outside,
        (current as { outside?: unknown }).outside,
      ))
  ) {
    throw new RehearsalError("Placement outside witness is immutable.");
  }
  // The writer rechecks the shape, all live bindings and the row it validated
  // in the UPDATE's snapshot. PostgreSQL rechecks the target revision after a wait.
  const {
    rows: [proof],
  } = await db.query<Snapshot & { advanced: boolean }>(
    `WITH proof AS MATERIALIZED (${snapshotSQL(true)}), updated AS (
      UPDATE ${table} SET revision=revision+1, payload=$5::pg_catalog.jsonb
      FROM proof WHERE revision=$4 AND proof.shape AND proof.named=1
        AND proof.live=$6::pg_catalog.jsonb AND proof.entries=$7::pg_catalog.jsonb
      RETURNING revision)
    SELECT proof.*, EXISTS (SELECT FROM updated) AS advanced FROM proof`,
    [
      ...args(target),
      revision,
      current,
      first.live,
      JSON.stringify(first.entries),
    ],
  );
  return proof.advanced;
}

/** After a conflict, end the caller's transaction promptly to release its locks. */
async function advance(
  db: Client,
  revision: string,
  step: Step,
  update: (
    record: Format1,
    members: Member[],
    live: Bindings,
    drift: boolean,
  ) => void,
) {
  const first = await prepareRecordWrite(db, step.destination, step.role);
  const state = boundPlacement(recorded(first, db, step.destination));
  if (!first.safe) throw new RehearsalError("Placement record indexes differ.");
  if (state.record.revision !== revision) return "conflict";
  if (revision === "9223372036854775807")
    throw new RehearsalError(
      "Placement revision has reached the bigint maximum.",
    );
  if (!checkpointFields.role(step.role) || !string(step.runId))
    throw new RehearsalError("Invalid placement step.");
  const current = structuredClone(state.record);
  update(current, first.members, first.live, state.state === "step");
  current.revision = String(BigInt(revision) + 1n);
  current.splitLedgerOids = first.ledgers;
  if (await writeProvenUpdate(db, step.destination, revision, current, first))
    return "advanced";
  const after = boundPlacement(await readPlacement(db, step.destination));
  if (after.record.revision !== revision) return "conflict";
  throw new RehearsalError("Placement state changed during advance.");
}

export async function rebindPreviewCopy(
  db: Client,
  { parentDigest }: { parentDigest: string },
  target: Target,
): Promise<"rebound" | "bound"> {
  if (!hash(parentDigest))
    throw new RehearsalError("Invalid parent endpoint digest.");
  if (target.endpointDigest === parentDigest)
    throw new RehearsalError("Destination matches parent endpoint.");
  const first = await prepareRecordWrite(db, target, null, placementSchemas);
  const state = recorded(first, db, target);
  if (!first.safe) throw new RehearsalError("Placement record indexes differ.");
  if (state.state === "ready" && !state.record.checkpoint) return "bound";
  if (state.state !== "invalid" || state.check !== "binding endpointDigest")
    throw new RehearsalError(
      state.state === "invalid" ? state.check : state.state,
    );
  const entry = first.entries?.[0];
  if (!entry || !validRecord(entry.payload, entry.revision))
    throw new RehearsalError("record format");
  const { payload, revision } = entry;
  if (payload.checkpoint !== null)
    throw new RehearsalError("Open placement checkpoint.");
  if (roles.some((k) => payload.receipts[k] === "pending"))
    throw new RehearsalError("Pending placement receipt.");
  if (!payload.splitLedgerOids)
    throw new RehearsalError("Split ledger bindings required.");
  if (payload.bindings.endpointDigest !== parentDigest)
    throw new RehearsalError("Stored endpoint digest differs from parent.");
  const current = structuredClone(payload);
  current.bindings.endpointDigest = first.live.endpointDigest;
  if (bindingDifference(current.bindings, first.live))
    throw new RehearsalError("Other placement bindings differ.");
  if (revision === "9223372036854775807")
    throw new RehearsalError(
      "Placement revision has reached the bigint maximum.",
    );
  current.revision = String(BigInt(revision) + 1n);
  current.splitLedgerOids = first.ledgers;
  const locked = await lockPauseTable(db, current.bindings, "ROW EXCLUSIVE");
  try {
    await db.query(
      `INSERT INTO shared.sync_metadata ("id", "key", "cursorId", "lastSyncedAt", "updatedAt")
      VALUES (
        $1::pg_catalog.text,
        'network-pause:preprod'::pg_catalog.text,
        'paused'::pg_catalog.text,
        pg_catalog.timezone('UTC'::pg_catalog.text, pg_catalog.clock_timestamp()),
        pg_catalog.timezone('UTC'::pg_catalog.text, pg_catalog.clock_timestamp())
      )
      ON CONFLICT ("key") DO UPDATE
        SET "cursorId" = 'paused'::pg_catalog.text,
            "updatedAt" = EXCLUDED."updatedAt"`,
      [uuidv7()],
    );
  } catch (error) {
    throw new RehearsalError(`Preprod pause write failed: ${sqlState(error)}.`);
  }
  const counts = await boundCounts(db, locked, {
    where: { key: "network-pause:preprod", cursorId: "paused" },
  });
  if (counts.length !== 1 || counts[0].count !== 1)
    throw new RehearsalError("Preprod pause check failed.");
  if (await writeProvenUpdate(db, target, revision, current, first))
    return "rebound";
  throw new RehearsalError("Placement state changed during rebind.");
}

export function checkpoint(
  db: Client,
  revision: string,
  step: Step & Pick<Checkpoint, "artifact" | "ledger">,
) {
  return advance(db, revision, step, (record, members) => {
    if (record.checkpoint)
      throw new RehearsalError("Placement step already open.");
    const { runId, role, artifact, ledger } = step;
    if (!hash(artifact) || !hash(ledger))
      throw new RehearsalError("Invalid placement step digests.");
    record.checkpoint = { runId, role, artifact, ledger, members };
  });
}
export function openStep(record: Format1, step: Step) {
  const open = record.checkpoint;
  if (!open || open.runId !== step.runId || open.role !== step.role)
    throw new RehearsalError("Matching open placement step required.");
  return open;
}
export function reseal(
  db: Client,
  revision: string,
  step: Step & { added: readonly string[]; removed: readonly string[] },
) {
  return advance(db, revision, step, (record, members, live) => {
    const open = openStep(record, step);
    const before = new Map(open.members);
    const after = new Map(members);
    const ids = new Set(before.values());
    const { added, removed } = step;
    if (
      !Array.isArray(added) ||
      !Array.isArray(removed) ||
      new Set(added).size !== added.length ||
      new Set(removed).size !== removed.length ||
      added.some(
        (n) => before.has(n) || !after.has(n) || ids.has(after.get(n)!),
      ) ||
      removed.some((n) => !before.has(n) || after.has(n)) ||
      open.members.some(
        ([n, id]) => !removed.includes(n) && after.get(n) !== id,
      ) ||
      members.some(([n]) => !before.has(n) && !added.includes(n))
    )
      throw new RehearsalError("Declared placement membership differs.");
    record.bindings.membership[step.role] = live.membership[step.role];
    open.members = members;
  });
}
export function sealReceipt(db: Client, revision: string, step: Step) {
  return advance(db, revision, step, (record, _, __, drift) => {
    openStep(record, step);
    if (drift || record.receipts[step.role] !== "pending")
      throw new RehearsalError(
        "A bound step with a pending receipt is required.",
      );
    record.receipts[step.role] =
      record.origin === "move" ? "resolved on move" : "applied on empty";
  });
}
export function stepEnd(db: Client, revision: string, step: Step) {
  return advance(db, revision, step, (record, _, __, drift) => {
    openStep(record, step);
    if (drift)
      throw new RehearsalError(
        "Reseal placement membership before ending the step.",
      );
    record.checkpoint = null;
  });
}
