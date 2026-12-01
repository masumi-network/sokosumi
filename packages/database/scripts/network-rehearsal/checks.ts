import { randomUUID } from "node:crypto";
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
    LEFT JOIN ${qualified(shared, "taskEvent")} e ON e."transactionId" = c."transactionId"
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
      (SELECT count(*) FROM ${qualified(shared, "soko_bot_delegation")}
        WHERE "network" IS NULL AND "jobId" IS NOT NULL) AS soko_bot_delegation,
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

export const linkNetworkCheck = (network: string) =>
  `CHECK (network = '${network}'::text)`;

export async function linkNetworkCheckGate(
  db: Client,
  table: (typeof linkTables)[number],
  parent: "taskEvent" | "soko_bot_delegation",
): Promise<Check> {
  const { rows } = await db.query<{
    network: string;
    found: boolean;
    definitions: string[];
    expressions: string[];
  }>(
    `
    SELECT n.network, t.oid IS NOT NULL AS found,
      coalesce(array_agg(pg_catalog.pg_get_constraintdef(c.oid, true) ORDER BY c.conname)
        FILTER (WHERE c.oid IS NOT NULL), '{}') AS definitions,
      coalesce(array_agg(pg_catalog.pg_get_expr(c.conbin, c.conrelid) ORDER BY c.conname)
        FILTER (WHERE c.oid IS NOT NULL), '{}') AS expressions
    FROM unnest(ARRAY['mainnet', 'preprod']) AS n(network)
    LEFT JOIN pg_catalog.pg_class t ON t.relname = $1 AND t.relkind = 'r'
      AND t.relnamespace = to_regnamespace(n.network)
    LEFT JOIN pg_catalog.pg_constraint c ON c.conrelid = t.oid AND c.contype = 'c'
    GROUP BY n.network, t.oid
    ORDER BY n.network
  `,
    [table],
  );
  // Every tag a link could carry: the Networks' names and every shared parent's tag.
  const {
    rows: [{ tags }],
  } = await db.query<{ tags: string[] }>(`
    SELECT array_agg(DISTINCT tag) AS tags FROM (
      SELECT unnest(ARRAY['mainnet', 'preprod']) AS tag
      UNION SELECT network FROM ${qualified("shared", parent)} WHERE network IS NOT NULL
    ) AS candidates
  `);
  const accepted = new Map<string, Set<string>>();
  for (const { network, found, expressions } of rows) {
    if (!found) continue;
    // A CHECK refuses only a false result; no CHECK accepts every tag. Each
    // tag is the table's own row type, so the column's type and collation
    // decide equality as they do for a write: a nondeterministic collation
    // can widen a CHECK whose text is unchanged.
    const { rows: tagRows } = await db.query<{ tag: string }>(
      `SELECT tag FROM unnest($1::text[]) AS candidates(tag),
         jsonb_populate_record(NULL::${qualified(network, table)},
           jsonb_build_object('network', tag)) AS row
       WHERE ${expressions.map((expression) => `(${expression}) IS NOT FALSE`).join(" AND ") || "true"}`,
      [tags],
    );
    accepted.set(network, new Set(tagRows.map((row) => row.tag)));
  }
  const [mainnet, preprod] = [accepted.get("mainnet"), accepted.get("preprod")];
  const counts = {
    missing_tables: rows.filter(({ found }) => !found).length,
    wrong_checks: rows.filter(
      ({ network, found, definitions }) =>
        found &&
        JSON.stringify(definitions) !==
          JSON.stringify([linkNetworkCheck(network)]),
    ).length,
    shared_tags:
      mainnet && preprod
        ? [...mainnet].filter((tag) => preprod.has(tag)).length
        : 0,
  };
  return {
    name: `Each Network's ${table} CHECK accepts only its own tag`,
    pass: Object.values(counts).every((count) => count === 0),
    detail: `Expected zero. ${Object.entries(counts)
      .map(([label, count]) => `${label} = ${count}`)
      .join(", ")}`,
  };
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

export function validatedKeysGate(db: Client) {
  return zeroGate(
    db,
    "Native foreign key validation",
    `
    SELECT count(*) AS invalid_keys FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND n.nspname IN ('public', 'shared', 'mainnet', 'preprod')
      AND (NOT c.convalidated OR NOT coalesce((to_jsonb(c)->>'conenforced')::boolean, true))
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

const writeOperations = ["INSERT", "UPDATE", "DELETE"] as const;
type WriteOperation = (typeof writeOperations)[number];
// PostgreSQL tgtype bits for a row trigger and the supported write operations.
const triggerEvent = { INSERT: 4, UPDATE: 16, DELETE: 8 };
const rowTrigger = 1;

interface WriteProbe {
  table: string;
  /** The table's schema when it is not the batch's. */
  schema?: string;
  id: string;
  /** The column `id` is found by, when it is not `id`. */
  key?: string;
  insert: string;
  parentId?: string;
  updateColumn?: string;
  /** None for a row that only carries the batch's probe: its own batch counts its trigger. */
  historyTrigger?: string;
  placementTrigger?: string;
}

// A Task charge's link with the rows it needs: a debit in the Network and a
// shared Task event tagged with it. The event names no debit in its column,
// whose key points at Mainnet's Transaction.
function chargeLink(network: "mainnet" | "preprod") {
  const [debitId, eventId] = [randomUUID(), randomUUID()];
  return {
    schema: network,
    name: "task_event_charge",
    probes: [
      {
        table: "Transaction",
        id: debitId,
        insert: '(id, amount, "updatedAt") VALUES ($1, -1, now())',
      },
      {
        table: "taskEvent",
        schema: "shared",
        id: eventId,
        insert: `(id, "taskId", "updatedAt", network)
          SELECT $1, id, now(), '${network}' FROM shared.task ORDER BY id LIMIT 1`,
      },
      {
        table: "task_event_charge",
        id: eventId,
        key: "taskEventId",
        insert: `("taskEventId", network, "transactionId") VALUES ($1, '${network}', $2)`,
        parentId: debitId,
        updateColumn: "transactionId",
        historyTrigger: "history_task_event_charge_sync",
      },
    ],
  } satisfies { schema: string; name: string; probes: WriteProbe[] };
}

function writeBatches() {
  const transaction: WriteProbe = {
    table: "Transaction",
    id: randomUUID(),
    insert: '(id, amount, "updatedAt") VALUES ($1, 1, now())',
    historyTrigger: "history_transaction_sync",
  };
  const jobId = randomUUID();
  const eventId = randomUUID();
  const job: WriteProbe[] = [
    {
      table: "Job",
      id: jobId,
      insert: `(id, "agentId", "agentJobId", "jobType", "workspaceId", "projectId", "updatedAt")
        SELECT $1, a.id, $1, 'FREE', p."workspaceId", p.id, now()
        FROM (SELECT id FROM mainnet."Agent" ORDER BY id LIMIT 1) a
        CROSS JOIN (SELECT id, "workspaceId" FROM shared.project ORDER BY id LIMIT 1) p`,
      updateColumn: "projectId",
      historyTrigger: "history_job_sync",
      placementTrigger: "job_project_workspace_placement",
    },
    {
      table: "jobEvent",
      id: eventId,
      insert: '(id, "jobId", "updatedAt") VALUES ($1, $2, now())',
      parentId: jobId,
      historyTrigger: "history_job_event_sync",
    },
    {
      table: "jobInput",
      id: randomUUID(),
      insert: `(id, "eventId", input, "updatedAt") VALUES ($1, $2, '{}', now())`,
      parentId: eventId,
      historyTrigger: "history_job_input_sync",
    },
    {
      table: "jobPurchase",
      id: randomUUID(),
      insert:
        '(id, "jobId", "externalId", "updatedAt") VALUES ($1, $2, $1, now())',
      parentId: jobId,
      historyTrigger: "history_job_purchase_sync",
    },
  ];
  return [
    {
      schema: "shared",
      probes: [
        {
          table: "taskEvent",
          id: randomUUID(),
          insert: `(id, "taskId", "updatedAt")
            SELECT $1, id, now() FROM shared.task ORDER BY id LIMIT 1`,
          historyTrigger: "history_task_event_sync",
        },
      ],
    },
    { schema: "mainnet", probes: [transaction] },
    { schema: "preprod", probes: [transaction] },
    { schema: "mainnet", probes: job },
    chargeLink("mainnet"),
    chargeLink("preprod"),
  ] satisfies { schema: string; name?: string; probes: WriteProbe[] }[];
}

export interface TriggerProbeEvidence {
  completed: number;
  expected: number;
}

export function triggerProbeKey(
  schema: string,
  table: string,
  trigger: string,
) {
  return qualified(schema, table) + "." + quote(trigger);
}

export async function writeSmoke(db: Client, roles: ApplicationRole[]) {
  const checks: Check[] = [];
  const evidence = new Map<string, TriggerProbeEvidence>();
  for (const { schema, probes, name: batchName } of writeBatches() as {
    schema: string;
    name?: string;
    probes: WriteProbe[];
  }[]) {
    const tables = probes.map((probe: WriteProbe) => {
      const table = qualified(probe.schema ?? schema, probe.table);
      const updateColumn = probe.updateColumn ?? "updatedAt";
      const expected: {
        name: string;
        events: readonly WriteOperation[];
      }[] = [
        ...(probe.historyTrigger
          ? [{ name: probe.historyTrigger, events: writeOperations }]
          : []),
        ...(probe.placementTrigger
          ? [
              {
                name: probe.placementTrigger,
                events: ["INSERT", "UPDATE"] as const,
              },
            ]
          : []),
      ];
      const triggers = expected.map((trigger) => {
        const count = {
          completed: 0,
          expected: trigger.events.length * roles.length * 2,
        };
        evidence.set(triggerProbeKey(schema, probe.table, trigger.name), count);
        const mask = trigger.events.reduce(
          (bits, operation) => bits | triggerEvent[operation],
          rowTrigger,
        );
        return { ...trigger, count, mask };
      });
      const { id } = probe;
      const key = quote(probe.key ?? "id");
      const update = quote(updateColumn);
      return {
        table,
        updateColumn,
        triggers,
        writes: {
          INSERT: {
            sql: `INSERT INTO ${table} ${probe.insert}`,
            values: probe.parentId ? [id, probe.parentId] : [id],
          },
          UPDATE: {
            sql: `UPDATE ${table} SET ${update} = ${probe.updateColumn ? update : "clock_timestamp()"} WHERE ${key} = $1`,
            values: [id],
          },
          DELETE: {
            sql: `DELETE FROM ${table} WHERE ${key} = $1`,
            values: [id],
          },
        },
      };
    });
    // Keep parent rows visible to the child triggers, then delete children first.
    const writes = [
      ...tables.flatMap((table) => [
        { ...table, operation: "INSERT" as const },
        { ...table, operation: "UPDATE" as const },
      ]),
      ...tables
        .toReversed()
        .map((table) => ({ ...table, operation: "DELETE" as const })),
    ];
    const primary = batchName ?? probes[0].table;
    for (const [index, role] of roles.entries()) {
      for (const [pathName, path] of [
        ["login", role.searchPath],
        ["schema", quote(schema)],
      ]) {
        const name = `Trigger write smoke, role ${index + 1}, ${pathName} path, ${schema}.${primary}`;
        let step = "Set application role and search path";
        let remaining = writes.map(({ operation, table }) =>
          tables.length === 1 ? operation : `${operation} ${table}`,
        );
        await db.query("BEGIN");
        try {
          await db.query(`SET LOCAL ROLE ${quote(role.name)}`);
          await db.query(
            "SELECT pg_catalog.set_config('search_path', $1, true)",
            [path],
          );
          await db.query("SET LOCAL row_security = on");
          step = "Verify enabled row trigger";
          for (const { table, triggers, updateColumn } of tables) {
            for (const trigger of triggers) {
              const {
                rows: [row],
              } = await db.query<{ enabled: boolean }>(
                `SELECT EXISTS (
                   SELECT FROM pg_catalog.pg_trigger t
                   WHERE t.tgrelid = pg_catalog.to_regclass($1) AND t.tgname = $2
                     AND NOT t.tgisinternal AND NOT t.tgdeferrable AND t.tgqual IS NULL
                     AND (t.tgtype & 61) = $3 AND t.tgenabled IN ('O', 'A')
                     AND (t.tgattr = '' OR EXISTS (
                       SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid = t.tgrelid
                         AND a.attname = $4 AND a.attnum = ANY(t.tgattr)
                     ))
                 ) AND current_setting('session_replication_role') IN ('origin', 'local') AS enabled`,
                [table, trigger.name, trigger.mask, updateColumn],
              );
              if (!row.enabled) {
                throw new RehearsalError(
                  `NOT CHECKED: ${table}.${quote(trigger.name)} is absent, disabled or does not fire on the probe writes.`,
                );
              }
            }
          }
          for (const { operation, writes: queries, triggers } of writes) {
            step = remaining[0];
            remaining = remaining.slice(1);
            const { sql, values } = queries[operation];
            if ((await db.query(sql, values)).rowCount !== 1) {
              throw new RehearsalError(
                `NOT CHECKED: ${step} affected no probe row. Probes need a visible Task or a visible Mainnet Agent and shared Project.`,
              );
            }
            for (const trigger of triggers) {
              if (trigger.events.includes(operation)) {
                trigger.count.completed++;
              }
            }
          }
          checks.push({
            name,
            pass: true,
            detail: "INSERT, UPDATE and DELETE succeeded and were rolled back.",
          });
        } catch (error) {
          const reason =
            error instanceof RehearsalError
              ? error.message
              : `${step}: ${sqlState(error)}.`;
          const skipped = remaining.length
            ? ` NOT CHECKED: ${remaining.join(", ")} need the preceding step to succeed.`
            : "";
          checks.push({ name, pass: false, detail: reason + skipped });
        } finally {
          await db.query("ROLLBACK");
        }
      }
    }
  }
  return { checks, evidence };
}
