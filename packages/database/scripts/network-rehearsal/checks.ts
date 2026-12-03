import type { Client } from "pg";
import { PrismaRaw } from "../../src/client.js";
import { creditBucketActivatesAtOrBeforeSql } from "../../src/helpers/credit.js";
import {
  type CatalogObject,
  qualified,
  quote,
  RehearsalError,
  sqlState,
} from "./catalog.js";
import {
  type ProbeSet,
  type ProbeWrite,
  probeKey,
  type TableProbe,
  writeProbes,
} from "./write-probes.js";

export interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

export interface Summary {
  count: string;
  checksum: string;
}

export async function summarizeTable(db: Client, table: CatalogObject) {
  // One streaming aggregate and zero binds. Independent sums of the two
  // halves of MD5 preserve row multiplicity and ignore heap order.
  const {
    rows: [summary],
  } = await db.query<Summary>(`
    SELECT count(*)::text AS count,
      coalesce(sum(('x' || left(hash, 16))::bit(64)::bigint), 0)::text || ':' ||
      coalesce(sum(('x' || right(hash, 16))::bit(64)::bigint), 0)::text AS checksum
    FROM (SELECT md5(row_to_json(t)::text) AS hash FROM ${qualified(table.schema, table.name)} t) hashes
  `);
  return summary;
}

export async function sequenceChecksum(db: Client, sequence: CatalogObject) {
  const {
    rows: [row],
  } = await db.query<{ checksum: string }>(`
    SELECT md5(last_value::text || ':' || is_called::text) AS checksum
    FROM ${qualified(sequence.schema, sequence.name)}
  `);
  return row.checksum;
}

type Layout = { shared: string; mainnet: string };
type Evidence = Summary & { name: string };
export type LayoutName = "public" | "split";

export const layouts: Record<LayoutName, Layout> = {
  public: { shared: "public", mainnet: "public" },
  split: { shared: "shared", mainnet: "mainnet" },
};

export async function ledger(
  db: Client,
  { mainnet, shared }: Layout,
  asOf: Date,
) {
  // Set-based versions of credits/balance.ts and the credit bucket repository:
  // personalized balance outside Organizations, and the two Organization-owned
  // totals (owned + enterprise). Ownership includes Project buckets. Seat and
  // Project eligibility determine spend scope and do not change ledger ownership.
  const sql = PrismaRaw.sql`
    WITH available AS (
      SELECT cb.id, cb."userId", cb."organizationId", cb."referenceType",
        cb.amount, cb.amount - COALESCE(SUM(cc.amount), 0) AS remaining
      FROM ${PrismaRaw.raw(qualified(mainnet, "credit_bucket"))} cb
      LEFT JOIN ${PrismaRaw.raw(qualified(mainnet, "credit_consumption"))} cc ON cc."bucketId" = cb.id
      WHERE (cb."expiresAt" IS NULL OR cb."expiresAt" > ${asOf})
        AND ${creditBucketActivatesAtOrBeforeSql(asOf)}
      GROUP BY cb.id
    ), wallets AS (
      SELECT 'Personal credit balances' AS name, u.id, 0 AS granted,
        COALESCE(SUM(a.remaining), 0) AS remaining
      FROM ${PrismaRaw.raw(qualified(shared, "user"))} u LEFT JOIN available a
        ON a."userId" = u.id AND a."organizationId" IS NULL
      GROUP BY u.id
      UNION ALL
      SELECT 'Organization-owned credit balances', o.id, COALESCE(SUM(a.amount), 0),
        COALESCE(SUM(GREATEST(a.remaining, 0)), 0)
      FROM ${PrismaRaw.raw(qualified(shared, "organization"))} o LEFT JOIN available a
        ON a."organizationId" = o.id AND a."userId" IS NULL
        AND a."referenceType" IS DISTINCT FROM 'ENTERPRISE_PERIOD'
        AND a."referenceType" IS DISTINCT FROM 'ENTERPRISE_TOP_UP'
      GROUP BY o.id
      UNION ALL
      SELECT 'Organization enterprise credit balances', o.id, COALESCE(SUM(a.amount), 0),
        COALESCE(SUM(GREATEST(a.remaining, 0)), 0)
      FROM ${PrismaRaw.raw(qualified(shared, "organization"))} o LEFT JOIN available a
        ON a."organizationId" = o.id AND a."referenceType" IN ('ENTERPRISE_PERIOD', 'ENTERPRISE_TOP_UP')
      GROUP BY o.id
    ), wallet_kinds(name) AS (
      VALUES ('Personal credit balances'), ('Organization-owned credit balances'),
        ('Organization enterprise credit balances')
    )
    SELECT w.name, count(b.id)::text AS count,
      md5(COALESCE(SUM(('x' || left(h.hash, 16))::bit(64)::bigint), 0)::text || ':' ||
        COALESCE(SUM(('x' || right(h.hash, 16))::bit(64)::bigint), 0)::text || ':' ||
        COALESCE(SUM(b.granted), 0)::text || ':' || COALESCE(SUM(b.remaining), 0)::text) AS checksum
    FROM wallet_kinds w LEFT JOIN wallets b USING (name)
    CROSS JOIN LATERAL (SELECT CASE WHEN b.id IS NOT NULL
      THEN md5(jsonb_build_array(b.id, b.granted, b.remaining)::text) END AS hash) h
    GROUP BY w.name
    UNION ALL
    SELECT name, count(t.id)::text, md5(COALESCE(SUM(t.amount), 0)::text)
    FROM ${PrismaRaw.raw(qualified(mainnet, "Transaction"))} t
    CROSS JOIN LATERAL (VALUES (CASE WHEN t.amount < 0 THEN 'Transaction debits'
      WHEN t.amount > 0 THEN 'Transaction credits' ELSE 'Zero-value transactions' END)) AS v(name)
    GROUP BY name
    ORDER BY name`;
  // The ledger timestamps are UTC values in timestamp-without-time-zone columns.
  const values = sql.values.map((value: unknown) =>
    value instanceof Date ? value.toISOString().slice(0, -1) : value,
  );
  return (await db.query<Evidence>(sql.text, values)).rows;
}

export async function statusCounts(db: Client, { mainnet, shared }: Layout) {
  return (
    await db.query<{ name: string; count: string }>(`
    SELECT 'Jobs / latest event / ' || COALESCE(e.status::text, '(none)') AS name, count(*)::text AS count
    FROM ${qualified(mainnet, "Job")} j
    LEFT JOIN LATERAL (
      SELECT status FROM ${qualified(mainnet, "jobEvent")} e WHERE e."jobId" = j.id
      ORDER BY e."createdAt" DESC, e.id DESC LIMIT 1
    ) e ON true GROUP BY e.status
    UNION ALL
    SELECT 'Jobs / purchase status / ' || COALESCE(p."onChainStatus"::text, '(none)'), count(*)::text
    FROM ${qualified(mainnet, "Job")} j LEFT JOIN ${qualified(mainnet, "jobPurchase")} p ON p."jobId" = j.id
    GROUP BY p."onChainStatus"
    UNION ALL SELECT 'Task events', count(*)::text FROM ${qualified(shared, "taskEvent")}
    UNION ALL SELECT 'Payment claims / ' || status::text, count(*)::text
    FROM ${qualified(mainnet, "task_payment_claim")} GROUP BY status
    ORDER BY name
  `)
  ).rows;
}

async function zeroGate(db: Client, name: string, sql: string): Promise<Check> {
  const {
    rows: [row],
  } = await db.query<Record<string, string>>(sql);
  return {
    name,
    pass: Object.values(row).every((value) => value === "0"),
    detail: `Expected zero. ${Object.entries(row)
      .map(([label, count]) => `${label} = ${count}`)
      .join(", ")}`,
  };
}

export function taskPaymentClaimsGate(db: Client, { mainnet, shared }: Layout) {
  return zeroGate(
    db,
    "Task payment claims",
    `
    SELECT
      count(*) FILTER (WHERE c.network <> 'Mainnet') AS tagged_not_mainnet,
      count(*) FILTER (
        WHERE c.status = 'PENDING'
          AND c.network IS DISTINCT FROM (
            CASE coalesce(e.network, 'mainnet') WHEN 'preprod' THEN 'Preprod' ELSE 'Mainnet' END
          )
      ) AS pending_tag_not_transaction_network,
      (SELECT count(*) FROM ${qualified(mainnet, "task_payment_claim")} c
        WHERE c.status NOT IN ('PURCHASED', 'REFUNDED')) AS non_final_claims
    FROM ${qualified(mainnet, "task_payment_claim")} c
    LEFT JOIN ${qualified(mainnet, "task_event_charge")} link ON link."transactionId" = c."transactionId"
    LEFT JOIN ${qualified(shared, "taskEvent")} e ON e.id = link."taskEventId"
  `,
  );
}

export function taskEventTagsGate(db: Client, { shared }: Layout) {
  return zeroGate(
    db,
    "Preprod-tagged Task events",
    `
    SELECT count(*) AS preprod_task_events FROM ${qualified(shared, "taskEvent")}
    WHERE network = 'preprod'
  `,
  );
}

// Ticket 54: a schedule lives in its Network's tables, and the move puts every
// schedule of today's layout into Mainnet's. A Preprod-tagged one would land there.
export function sokoBotScheduleTagsGate(db: Client, { mainnet }: Layout) {
  return zeroGate(
    db,
    "Preprod-tagged Soko Bot schedules",
    `
    SELECT count(*) AS preprod_soko_bot_schedules FROM ${qualified(mainnet, "soko_bot_schedule")}
    WHERE network = 'preprod'
  `,
  );
}

export function historyJobTagsGate(db: Client, { shared }: Layout) {
  return zeroGate(
    db,
    "History JOB Network tags",
    `SELECT count(*) AS untagged_jobs FROM ${qualified(shared, "history")}
     WHERE kind = 'JOB' AND network IS NULL`,
  );
}

export function sokoBotCatchUpGate(db: Client, { shared, mainnet }: Layout) {
  return zeroGate(
    db,
    "Soko Bot Network catch-up",
    `
    SELECT
      (SELECT count(*) FROM ${qualified(shared, "soko_bot_turn")}
        WHERE "network" IS NULL) AS soko_bot_turn,
      (SELECT count(*) FROM ${qualified(mainnet, "soko_bot_schedule")}
        WHERE "network" IS NULL AND "jobId" IS NOT NULL) AS soko_bot_schedule
  `,
  );
}

// Ticket 54: each physical link table accepts only its own Network's
// tag, a fixed literal in its one CHECK. Two tables that accepted a common tag
// could each hold a link for the same shared event or delegation.
export const linkTables = [
  "task_event_charge",
  "soko_bot_delegation_job",
] as const;

// Each link's parent is a shared table, reached by one foreign key.
export const linkParents = {
  task_event_charge: {
    table: "taskEvent",
    columns: ["taskEventId", "network"],
    references: ["id", "network"],
  },
  soko_bot_delegation_job: {
    table: "soko_bot_delegation",
    columns: ["delegationId", "network"],
    references: ["id", "network"],
  },
} as const;

/** The OIDs a caller trusts: a link's two tables and its shared parent. */
export type LinkBinding = Partial<
  Record<"mainnet" | "preprod" | "parent", string>
>;

/**
 * Reads a link's binding by name: the OID of each name that is an ordinary
 * table now. It proves nothing by itself; the gate compares it after its
 * locks. `schemas` says where each name lives before the move.
 */
export async function linkBinding(
  db: Client,
  table: (typeof linkTables)[number],
  schemas: Record<keyof LinkBinding, string> = {
    mainnet: "mainnet",
    preprod: "preprod",
    parent: "shared",
  },
): Promise<LinkBinding> {
  const { rows } = await db.query<{ role: keyof LinkBinding; oid: string }>(
    `SELECT w.role, c.oid::text AS oid
     FROM unnest($1::text[], $2::text[], $3::text[]) AS w(role, schema, name)
     JOIN pg_catalog.pg_namespace n ON n.nspname = w.schema
     JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = w.name
       AND c.relkind = 'r'`,
    [
      Object.keys(schemas),
      Object.values(schemas),
      Object.keys(schemas).map((role) =>
        role === "parent" ? linkParents[table].table : table,
      ),
    ],
  );
  return Object.fromEntries(rows.map(({ role, oid }) => [role, oid]));
}

async function setting(db: Client, name: string) {
  const { rows } = await db.query<{ value: string }>(
    "SELECT pg_catalog.current_setting($1) AS value",
    [name],
  );
  return rows[0].value;
}

/** A proof read must begin after its locks: a frozen snapshot cannot. */
export async function requireReadCommitted(db: Client, what: string) {
  if ((await setting(db, "transaction_isolation")) !== "read committed")
    throw new RehearsalError(`${what} needs READ COMMITTED.`);
}

export const linkNetworkCheck = (network: string) =>
  `CHECK (network = '${network}'::text)`;

// pg_constraint.conenforced exists from PostgreSQL 18. Where the column
// exists, only a true counts: a false, a NULL or another value refuses.
export const enforced = (row: string) =>
  `(NOT (pg_catalog.to_jsonb(${row}) ? 'conenforced')
    OR (pg_catalog.to_jsonb(${row})->>'conenforced') = 'true') IS TRUE`;

/**
 * A static proof, read after the locks that pin it. Both link tables are
 * locked first (ACCESS SHARE makes a CHECK change, a column change, a rename
 * and a replacement wait), then one READ COMMITTED statement, whose snapshot
 * therefore begins after the locks, reads the tables those names now are and
 * requires this backend's lock on each. `bound` are the OIDs the caller
 * trusts. Nothing from the catalog is evaluated: one CHECK whose definition
 * is exactly the canonical text, under a pinned search path, on a `text`
 * column with a deterministic collation and with no dependency outside its
 * table, accepts its own tag and no other by PostgreSQL's built-in equality.
 *
 * The same locks and statement require what the links hang on: the shared
 * parent as an ordinary table, and from each link table one validated,
 * enforced foreign key to it on the expected column pairs. The parent's rows
 * are not read. A caller that writes afterwards calls this in the writing
 * transaction: the proof ends with the transaction's locks.
 */
export async function linkNetworkCheckGate(
  db: Client,
  table: (typeof linkTables)[number],
  bound: LinkBinding,
): Promise<Check> {
  const networks = ["mainnet", "preprod"] as const;
  const result = (counts: Record<string, number>): Check => ({
    name: `Each Network's ${table} CHECK accepts only its own tag`,
    pass: Object.values(counts).every((count) => count === 0),
    detail: `Expected zero. ${Object.entries(counts)
      .map(([label, count]) => `${label} = ${count}`)
      .join(", ")}`,
  });
  const parent = linkParents[table];
  // A repeatable-read snapshot can predate the locks and cannot tell.
  await requireReadCommitted(db, `The ${table} CHECK gate`);
  // A missing table refuses here: a failed LOCK would cost the caller a statement.
  const present = Object.keys(await linkBinding(db, table)).length;
  const unproven = {
    wrong_checks: 0,
    invalid_checks: 0,
    unsafe_checks: 0,
    missing_keys: 0,
  };
  if (present < 3) return result({ missing_tables: 3 - present, ...unproven });
  // The savepoint keeps the caller's transaction usable when the lock fails.
  await db.query("SAVEPOINT link_check_gate");
  try {
    await db.query(
      `LOCK TABLE ${[
        ...networks.map((network) => qualified(network, table)),
        qualified("shared", parent.table),
      ]
        .map((name) => `ONLY ${name}`)
        .join(", ")} IN ACCESS SHARE MODE`,
    );
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT link_check_gate");
    throw new RehearsalError(`${table} cannot be locked: ${sqlState(error)}.`);
  } finally {
    await db.query("RELEASE SAVEPOINT link_check_gate");
  }
  // The deparser qualifies whatever the path does not show: under pg_catalog
  // alone an operator, function or type of ours cannot print as a built-in.
  // It also quotes every identifier when the session asks for that.
  const pinned = ["search_path", "quote_all_identifiers"] as const;
  const was = [await setting(db, pinned[0]), await setting(db, pinned[1])];
  await db.query(
    "SET LOCAL search_path = pg_catalog; SET LOCAL quote_all_identifiers = off",
  );
  // pg_locks is not a snapshot: it shows what this backend holds now. The
  // kind is read here, after the last lock, as the names are.
  const held = (relation: string) =>
    `${relation}.relkind = 'r' AND EXISTS (SELECT FROM pg_catalog.pg_locks l
        WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted AND l.locktype = 'relation'
          AND l.mode = 'AccessShareLock' AND l.relation = ${relation}.oid
          AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d
            WHERE d.datname = pg_catalog.current_database()))`;
  const named = (relation: string, key: string, parameter: string) =>
    `(SELECT array_agg(a.attname::text ORDER BY u.position)
        FROM unnest(${key}) WITH ORDINALITY AS u(attnum, position)
        JOIN pg_catalog.pg_attribute a ON a.attrelid = ${relation} AND a.attnum = u.attnum)
      = ${parameter}::text[]`;
  const { rows } = await db.query<{
    network: (typeof networks)[number];
    oid: string | null;
    parent: string | null;
    keyed: boolean;
    definitions: string[];
    valid: boolean;
    safe: boolean | null;
  }>(
    `
    SELECT n.network, t.oid::text AS oid, p.oid::text AS parent,
      EXISTS (SELECT FROM pg_catalog.pg_constraint k
        WHERE k.contype = 'f' AND k.conrelid = t.oid AND k.confrelid = p.oid
          AND k.convalidated AND ${enforced("k")}
          AND ${named("k.conrelid", "k.conkey", "$4")}
          AND ${named("k.confrelid", "k.confkey", "$5")}) AS keyed,
      checks.definitions, checks.valid,
      a.atttypid = 'pg_catalog.text'::pg_catalog.regtype AND coll.collisdeterministic
        AND NOT checks.foreign_code AS safe
    FROM unnest($2::text[]) AS n(network)
    LEFT JOIN pg_catalog.pg_namespace ns ON ns.nspname = n.network
    LEFT JOIN pg_catalog.pg_class t ON t.relname = $1
      AND t.relnamespace = ns.oid AND ${held("t")}
    LEFT JOIN pg_catalog.pg_class p ON p.relname = $3 AND ${held("p")}
      AND p.relnamespace = (SELECT s.oid FROM pg_catalog.pg_namespace s
        WHERE s.nspname = 'shared')
    LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attname = 'network'
      AND NOT a.attisdropped
    LEFT JOIN pg_catalog.pg_collation coll ON coll.oid = a.attcollation
    CROSS JOIN LATERAL (
      SELECT coalesce(array_agg(pg_catalog.pg_get_constraintdef(c.oid, true) ORDER BY c.conname), '{}') AS definitions,
        coalesce(bool_and(c.conname = $1 || '_network_check' AND c.convalidated
          AND ${enforced("c")}), false) AS valid,
        coalesce(bool_or(EXISTS (SELECT FROM pg_catalog.pg_depend d
          WHERE d.classid = 'pg_catalog.pg_constraint'::pg_catalog.regclass AND d.objid = c.oid
            AND NOT (d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
              AND d.refobjid = t.oid))), false) AS foreign_code
      FROM pg_catalog.pg_constraint c WHERE c.conrelid = t.oid AND c.contype = 'c'
    ) checks
    ORDER BY n.network
  `,
    [table, networks, parent.table, parent.columns, parent.references],
  );
  await db.query(
    "SELECT pg_catalog.set_config($1, $2, true), pg_catalog.set_config($3, $4, true)",
    [pinned[0], was[0], pinned[1], was[1]],
  );
  const found = rows.filter(
    ({ network, oid }) => oid && bound[network] === oid,
  );
  const parented = rows.every(
    (row) => row.parent && row.parent === bound.parent,
  );
  return result({
    missing_tables: rows.length - found.length + Number(!parented),
    wrong_checks: found.filter(
      ({ network, definitions }) =>
        JSON.stringify(definitions) !==
        JSON.stringify([linkNetworkCheck(network)]),
    ).length,
    invalid_checks: found.filter(({ valid }) => !valid).length,
    unsafe_checks: found.filter(({ safe }) => !safe).length,
    missing_keys: found.filter(({ keyed }) => !keyed).length,
  });
}

export function orphanGate(db: Client, keys: CatalogObject[]) {
  const parts = keys.map(({ schema, table, name, details }) => {
    const ref = details.reference;
    if (!ref || !["s", "f"].includes(ref.match)) {
      throw new RehearsalError(
        `Unsupported match rule on ${schema}.${table}.${name}.`,
      );
    }
    const columns = ref.sourceColumns.map((column) => `c.${quote(column)}`);
    const present = columns
      .map((column) => `${column} IS NOT NULL`)
      .join(ref.match === "f" ? " OR " : " AND ");
    const equal = ref.columns
      .map((column, index) => `p.${quote(column)} = ${columns[index]}`)
      .join(" AND ");
    return `SELECT count(*) AS n FROM ${qualified(schema, table)} c WHERE (${present})
      AND NOT EXISTS (SELECT FROM ${qualified(ref.schema, ref.table)} p WHERE ${equal})`;
  });
  return zeroGate(
    db,
    "Orphans on catalogued keys",
    `
    SELECT COALESCE(sum(n), 0)::text AS orphan_rows FROM (
      SELECT 0 AS n ${parts.map((sql) => `UNION ALL ${sql}`).join("\n")}
    ) counts
  `,
  );
}

export async function validatedKeysGate(db: Client) {
  await requireReadCommitted(db, "The foreign key gate");
  return zeroGate(
    db,
    "Native foreign key validation",
    `
    SELECT count(*) AS invalid_keys FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND n.nspname IN ('public', 'shared', 'mainnet', 'preprod')
      AND (NOT c.convalidated OR NOT ${enforced("c")})
  `,
  );
}

export function nonemptyPreprodGate(db: Client, tables: CatalogObject[]) {
  const counts = tables.map(
    (row) =>
      `(SELECT CASE WHEN EXISTS (SELECT FROM ${qualified(row.schema, row.name)}) THEN 1 ELSE 0 END)`,
  );
  return zeroGate(
    db,
    "Preprod is empty",
    `
    SELECT (0 + ${counts.length ? counts.join(" + ") : "0"})::text AS nonempty_preprod_tables
  `,
  );
}

export interface ApplicationRole {
  name: string;
  searchPath: string;
}

export async function applicationRoles(db: Client, names: string[]) {
  const { rows } = await db.query<{
    name: string;
    searchPath: string | null;
  }>(
    `SELECT r.rolname AS name,
        CASE WHEN r.rolname = current_user THEN current_setting('search_path')
          ELSE coalesce(
            (SELECT substr(setting, length('search_path=') + 1)
             FROM pg_catalog.pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) config(setting)
             WHERE s.setdatabase IN (0, d.oid) AND s.setrole IN (0, r.oid)
               AND setting LIKE 'search_path=%'
             ORDER BY s.setrole DESC, s.setdatabase DESC LIMIT 1),
            (SELECT setting FROM pg_catalog.pg_settings WHERE name = 'search_path'
              AND source NOT IN ('user', 'database user', 'client', 'session', 'override'))
          ) END AS "searchPath"
     FROM pg_catalog.pg_roles r
     CROSS JOIN pg_catalog.pg_database d
     WHERE d.datname = current_database()
       AND r.rolcanlogin
       AND (r.rolname = ANY($1) OR (cardinality($1::text[]) = 0 AND r.rolname = current_user))
     ORDER BY r.rolname`,
    [names],
  );
  if (
    rows.length !== Math.max(1, names.length) ||
    rows.some(({ searchPath }) => searchPath === null)
  ) {
    throw new RehearsalError(
      "Could not resolve every application login role and its configured search path.",
    );
  }
  return rows as ApplicationRole[];
}

export interface TriggerProbeEvidence {
  // Firings PostgreSQL counted against the firings the probes plan.
  fired: number;
  expected: number;
  // Why PostgreSQL could not count this trigger's firings.
  notChecked?: string;
  // A precondition or a single write that failed: the trigger is absent or
  // disabled, or it fired differently than planned for one role and path.
  problem?: string;
  // Counted by an enabled and disabled pair, not by PostgreSQL's call counter.
  paired?: boolean;
}

export function triggerProbeKey(
  schema: string,
  table: string,
  trigger: string,
) {
  return qualified(schema, table) + "." + quote(trigger);
}

const countedBy = "PostgreSQL cannot count function calls for this role";
const connectionEnded = "the probe connection ended";

async function functionCalls(db: Client, functions: string[]) {
  const { rows } = await db.query<{ id: string; calls: string }>(
    `SELECT funcid::text AS id, calls::text FROM pg_catalog.pg_stat_xact_user_functions
     WHERE funcid::text = ANY($1)`,
    [functions],
  );
  return new Map(rows.map(({ id, calls }) => [id, Number(calls)]));
}

async function inSavepoint(db: Client, run: () => Promise<void>) {
  await db.query("SAVEPOINT probe_write");
  try {
    await run();
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT probe_write");
    throw error;
  } finally {
    await db.query("RELEASE SAVEPOINT probe_write").catch(() => {});
  }
}

interface LiveTrigger {
  functionId: string;
  enabled: boolean;
}

// The write must be refused with the trigger enabled and accepted with only
// that trigger disabled; the disabling is undone with the savepoint.
async function refusalPair(
  db: Client,
  role: string,
  probe: TableProbe,
  write: ProbeWrite,
  trigger: string,
) {
  const { text, values } = write.statement;
  await db.query("SAVEPOINT probe_refusal");
  try {
    let accepted = false;
    await db.query("SAVEPOINT probe_attempt");
    try {
      await db.query(text, values);
      accepted = true;
    } catch {
      // A refusal is the expected outcome.
    }
    await db.query("ROLLBACK TO SAVEPOINT probe_attempt");
    if (accepted)
      throw new RehearsalError("accepted with the trigger enabled.");
    await db.query("RESET ROLE");
    await db.query(
      `ALTER TABLE ${qualified(probe.schema, probe.table)} DISABLE TRIGGER ${quote(trigger)}`,
    );
    await db.query(`SET LOCAL ROLE ${quote(role)}`);
    const refusedAgain = await db.query(text, values).then(
      ({ rowCount }) => rowCount !== 1,
      () => true,
    );
    if (refusedAgain) {
      throw new RehearsalError("refused also with the trigger disabled.");
    }
  } finally {
    await db.query("ROLLBACK TO SAVEPOINT probe_refusal");
    await db.query("RELEASE SAVEPOINT probe_refusal");
  }
}

interface Smoke {
  failures: string[];
  skipped: string[];
  writes: number;
}

async function probeTransaction(
  db: Client,
  role: ApplicationRole,
  pathFor: (schema: string) => string,
  set: ProbeSet,
  evidence: Map<string, TriggerProbeEvidence>,
  where: string,
  prove: () => Promise<void>,
): Promise<Smoke> {
  const smoke: Smoke = { failures: [], skipped: [], writes: 0 };
  let step = "Prove what the writes depend on";
  await db.query("BEGIN");
  try {
    await prove();
    step = "Set application role and search path";
    await db.query("SET LOCAL track_functions = 'pl'");
    await db.query(`SET LOCAL ROLE ${quote(role.name)}`);
    const useSchema = (schema: string) =>
      db.query("SELECT pg_catalog.set_config('search_path', $1, true)", [
        pathFor(schema),
      ]);
    await useSchema("shared");
    await db.query("SET LOCAL row_security = on");
    step = "Read the trigger catalog";
    const { rows } = await db.query<
      LiveTrigger & { schema: string; table: string; name: string }
    >(
      `SELECT n.nspname AS schema, c.relname AS "table", t.tgname AS name,
         t.tgfoid::text AS "functionId",
         t.tgenabled IN ('O', 'A')
           AND current_setting('session_replication_role') IN ('origin', 'local') AS enabled
       FROM pg_catalog.pg_trigger t
       JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE NOT t.tgisinternal AND n.nspname = ANY($1)`,
      [[...new Set(set.probes.map(({ schema }) => schema))]],
    );
    const live = new Map(
      rows.map((row) => [
        triggerProbeKey(row.schema, row.table, row.name),
        row,
      ]),
    );
    for (const probe of set.probes) {
      for (const trigger of probe.triggers) {
        const key = triggerProbeKey(probe.schema, probe.table, trigger.name);
        if (!live.get(key)?.enabled) {
          const entry = evidence.get(key);
          if (entry) {
            entry.problem = "the trigger is absent or disabled after the move";
          }
        }
      }
    }
    step = "Create parent rows";
    for (const { text, values } of set.world) await db.query(text, values);

    const writes = [
      ...set.probes.flatMap((probe) =>
        probe.writes
          .filter(({ phase }) => phase !== "delete")
          .map((write) => ({ probe, write })),
      ),
      ...set.probes
        .toReversed()
        .flatMap((probe) =>
          probe.writes
            .filter(({ phase }) => phase === "delete")
            .map((write) => ({ probe, write })),
        ),
    ];
    const broken = new Set<string>();
    for (const { probe, write } of writes) {
      const key = probeKey(probe.schema, probe.table);
      const label = `${write.name} ${qualified(probe.schema, probe.table)}`;
      if (broken.has(key) || probe.needs.some((need) => broken.has(need))) {
        smoke.skipped.push(label);
        broken.add(key);
        continue;
      }
      step = label;
      try {
        await useSchema(probe.schema);
        const refusing = probe.triggers.find(({ refuses }) =>
          refuses?.includes(write.name),
        );
        if (refusing) {
          await refusalPair(db, role.name, probe, write, refusing.name);
          const entry = evidence.get(
            triggerProbeKey(probe.schema, probe.table, refusing.name),
          )!;
          entry.fired++;
          entry.paired = true;
        } else {
          await inSavepoint(db, async () => {
            const functions = [
              ...new Set(
                probe.triggers.flatMap(
                  ({ name }) =>
                    live.get(triggerProbeKey(probe.schema, probe.table, name))
                      ?.functionId ?? [],
                ),
              ),
            ];
            const before = await functionCalls(db, functions);
            const { rowCount } = await db.query(
              write.statement.text,
              write.statement.values,
            );
            if (rowCount !== 1) {
              throw new RehearsalError(`affected ${rowCount} rows, not one.`);
            }
            const after = await functionCalls(db, functions);
            for (const functionId of functions) {
              const calls =
                (after.get(functionId) ?? 0) - (before.get(functionId) ?? 0);
              const sharing = probe.triggers.filter(
                ({ name }) =>
                  live.get(triggerProbeKey(probe.schema, probe.table, name))
                    ?.functionId === functionId,
              );
              const planned = sharing.filter(({ fires }) =>
                fires.includes(write.name),
              );
              if (planned.length > 1) {
                throw new RehearsalError(
                  "two triggers on one table share a function and an event.",
                );
              }
              // A function shared by two triggers is attributed by the write.
              for (const trigger of planned.length ? planned : sharing) {
                const entry = evidence.get(
                  triggerProbeKey(probe.schema, probe.table, trigger.name),
                )!;
                entry.fired += calls;
                // Decided per write, role and path: never from a sum, where
                // a missing firing here is hidden by an extra one elsewhere.
                if (calls !== planned.length) {
                  entry.problem ??= `fired ${calls} times, not ${planned.length}, for ${write.name} under ${where}`;
                }
              }
            }
          });
        }
        smoke.writes++;
      } catch (error) {
        smoke.failures.push(
          `${label}: ${error instanceof RehearsalError ? error.message : sqlState(error) + "."}`,
        );
        broken.add(key);
      }
    }
  } catch (error) {
    smoke.failures.push(
      `${step}: ${error instanceof RehearsalError ? error.message : sqlState(error) + "."}`,
    );
    for (const probe of set.probes) {
      for (const { name } of probe.triggers) {
        const entry = evidence.get(
          triggerProbeKey(probe.schema, probe.table, name),
        );
        if (entry && !entry.notChecked) {
          entry.notChecked = "the parent rows or the probe session failed";
        }
      }
    }
  }
  // The transaction is the harness's own and ends in ROLLBACK, always.
  await db.query("ROLLBACK");
  return smoke;
}

export async function writeSmoke(
  db: Client,
  roles: ApplicationRole[],
  build: () => ProbeSet = writeProbes,
  // Runs first in each probe transaction, as the session's own role.
  prove: () => Promise<void> = async () => {},
) {
  const checks: Check[] = [];
  const evidence = new Map<string, TriggerProbeEvidence>();
  for (const probe of build().probes) {
    for (const trigger of probe.triggers) {
      evidence.set(triggerProbeKey(probe.schema, probe.table, trigger.name), {
        fired: 0,
        expected:
          (trigger.refuses?.length ?? trigger.fires.length) * roles.length * 2,
      });
    }
  }
  const notCheckedAll = (reason: string) => {
    for (const entry of evidence.values()) entry.notChecked ??= reason;
  };
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL track_functions = 'pl'");
  } catch (error) {
    notCheckedAll(countedBy);
    checks.push({
      name: "Trigger function calls are counted",
      pass: false,
      detail: `NOT CHECKED: ${countedBy}. ${sqlState(error)}.`,
    });
    return { checks, evidence };
  } finally {
    await db.query("ROLLBACK");
  }
  for (const [index, role] of roles.entries()) {
    for (const [pathName, pathFor] of [
      ["login", () => role.searchPath],
      ["schema", quote],
    ] as const) {
      const name = `Trigger write smoke, role ${index + 1}, ${pathName} path`;
      let smoke: Smoke;
      try {
        smoke = await probeTransaction(
          db,
          role,
          pathFor,
          build(),
          evidence,
          `role ${index + 1}, ${pathName} path`,
          prove,
        );
      } catch {
        // ROLLBACK itself failed: the connection is gone.
        notCheckedAll(connectionEnded);
        checks.push({
          name,
          pass: false,
          detail: `NOT CHECKED: ${connectionEnded}.`,
        });
        return { checks, evidence };
      }
      checks.push({
        name,
        pass: !smoke.failures.length && !smoke.skipped.length,
        detail:
          smoke.failures.length || smoke.skipped.length
            ? [
                ...smoke.failures,
                ...(smoke.skipped.length
                  ? [
                      `NOT CHECKED: ${smoke.skipped.join(", ")} need the preceding step to succeed.`,
                    ]
                  : []),
              ].join(" ")
            : `${smoke.writes} probe writes ran in savepoints and were rolled back.`,
      });
    }
  }
  return { checks, evidence };
}

// Rows 1 to 3 of the state table: an inventory with no probe, a probe with no
// trigger, and a trigger that was not counted firing as often as planned.
export function triggerFiringChecks(
  catalogKeys: string[],
  evidence: Map<string, TriggerProbeEvidence>,
): Check[] {
  const checks: Check[] = [];
  const live = new Set(catalogKeys);
  for (const key of catalogKeys) {
    if (!evidence.has(key)) {
      checks.push({
        name: `Trigger probe ${key}`,
        pass: false,
        detail: `No probe for ${key}.`,
      });
    }
  }
  let notChecked = 0;
  for (const [key, entry] of evidence) {
    if (!live.has(key)) {
      checks.push({
        name: `Trigger probe ${key}`,
        pass: false,
        detail: `Probe for a trigger that does not exist: ${key}.`,
      });
    } else if (entry.notChecked) {
      notChecked++;
    } else if (entry.problem || entry.fired !== entry.expected) {
      checks.push({
        name: `Trigger probe ${key}`,
        pass: false,
        detail: entry.problem ?? `Fired ${entry.fired} of ${entry.expected}.`,
      });
    }
  }
  const failed = checks.length + notChecked;
  checks.push({
    name: "Every user trigger fired as planned",
    pass: failed === 0,
    detail: failed
      ? `${failed} of ${catalogKeys.length} triggers were not counted firing as planned${notChecked ? `; ${notChecked} NOT CHECKED` : ""}.`
      : `PostgreSQL counted every planned firing of ${catalogKeys.length} user triggers under every selected role and search path.`,
  });
  return checks;
}

export interface Membership {
  role: string;
  member: string;
  grantor: string;
  admin: boolean;
  inherit: boolean;
  set: boolean;
}

// Memberships of the selected roles, the mover and the owners of the compared
// schemas' objects, by role name: OIDs differ between a database and its fork.
export async function roleMemberships(
  db: Client,
  roles: string[],
  schemas: string[],
) {
  const { rows } = await db.query<Membership>(
    `WITH owners AS (
       SELECT pg_catalog.pg_get_userbyid(c.relowner) AS name FROM pg_catalog.pg_class c
         WHERE c.relnamespace IN (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = ANY($2))
       UNION SELECT pg_catalog.pg_get_userbyid(p.proowner) FROM pg_catalog.pg_proc p
         WHERE p.pronamespace IN (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = ANY($2))
       UNION SELECT pg_catalog.pg_get_userbyid(t.typowner) FROM pg_catalog.pg_type t
         WHERE t.typnamespace IN (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = ANY($2))
       UNION SELECT pg_catalog.pg_get_userbyid(n.nspowner) FROM pg_catalog.pg_namespace n
         WHERE n.nspname = ANY($2)
     ), compared AS (
       SELECT name FROM unnest($1::text[]) AS name
       UNION SELECT current_user::text
       UNION SELECT o.name FROM owners o WHERE o.name <> ''
     )
     SELECT r.rolname AS role, m.rolname AS member, g.rolname AS grantor,
       am.admin_option AS admin, am.inherit_option AS inherit, am.set_option AS "set"
     FROM pg_catalog.pg_auth_members am
     JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
     JOIN pg_catalog.pg_roles m ON m.oid = am.member
     JOIN pg_catalog.pg_roles g ON g.oid = am.grantor
     WHERE r.rolname IN (SELECT name FROM compared) OR m.rolname IN (SELECT name FROM compared)
     ORDER BY r.rolname COLLATE "C", m.rolname COLLATE "C", g.rolname COLLATE "C"`,
    [roles, schemas],
  );
  return rows;
}

const membershipLabel = (row: Membership) =>
  `${row.role} granted to ${row.member} by ${row.grantor} (admin ${row.admin}, inherit ${row.inherit}, set ${row.set})`;

export function membershipCheck(
  before: Membership[],
  after: Membership[],
): Check {
  const index = (rows: Membership[]) =>
    new Map(
      rows.map((row) => [
        JSON.stringify([row.role, row.member, row.grantor]),
        row,
      ]),
    );
  const [was, now] = [index(before), index(after)];
  const changes = [
    ...[...now]
      .filter(([key]) => !was.has(key))
      .map(([, row]) => `added: ${membershipLabel(row)}`),
    ...[...was]
      .filter(([key]) => !now.has(key))
      .map(([, row]) => `removed: ${membershipLabel(row)}`),
    ...[...now]
      .filter(([key, row]) => {
        const old = was.get(key);
        return old && membershipLabel(old) !== membershipLabel(row);
      })
      .map(
        ([key, row]) =>
          `changed: ${membershipLabel(was.get(key)!)} became ${membershipLabel(row)}`,
      ),
  ];
  return {
    name: "Role memberships",
    pass: changes.length === 0,
    detail: changes.length
      ? `Role membership changed. ${changes.join("; ")}.`
      : `Equal before and after: ${before.length ? before.map(membershipLabel).join("; ") : "no memberships"}.`,
  };
}
