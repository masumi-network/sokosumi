import type { Client } from "pg";
import { creditBucketActivatesAtOrBeforeSql } from "../../src/helpers/credit.js";
import {
  type CatalogObject,
  qualified,
  quote,
  RehearsalError,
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
  return (
    await db.query<Evidence>(
      `
    WITH available AS (
      SELECT cb.id, cb."userId", cb."organizationId", cb."referenceType",
        cb.amount, cb.amount - COALESCE(SUM(cc.amount), 0) AS remaining
      FROM ${qualified(mainnet, "credit_bucket")} cb
      LEFT JOIN ${qualified(mainnet, "credit_consumption")} cc ON cc."bucketId" = cb.id
      WHERE (cb."expiresAt" IS NULL OR cb."expiresAt" > $1)
        AND ${creditBucketActivatesAtOrBeforeSql(asOf).text}
      GROUP BY cb.id
    ), wallets AS (
      SELECT 'Personal credit balances' AS name, u.id, 0 AS granted,
        COALESCE(SUM(a.remaining), 0) AS remaining
      FROM ${qualified(shared, "user")} u LEFT JOIN available a
        ON a."userId" = u.id AND a."organizationId" IS NULL
      GROUP BY u.id
      UNION ALL
      SELECT 'Organization-owned credit balances', o.id, COALESCE(SUM(a.amount), 0),
        COALESCE(SUM(GREATEST(a.remaining, 0)), 0)
      FROM ${qualified(shared, "organization")} o LEFT JOIN available a
        ON a."organizationId" = o.id AND a."userId" IS NULL
        AND a."referenceType" IS DISTINCT FROM 'ENTERPRISE_PERIOD'
        AND a."referenceType" IS DISTINCT FROM 'ENTERPRISE_TOP_UP'
      GROUP BY o.id
      UNION ALL
      SELECT 'Organization enterprise credit balances', o.id, COALESCE(SUM(a.amount), 0),
        COALESCE(SUM(GREATEST(a.remaining, 0)), 0)
      FROM ${qualified(shared, "organization")} o LEFT JOIN available a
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
    FROM ${qualified(mainnet, "Transaction")} t
    CROSS JOIN LATERAL (VALUES (CASE WHEN t.amount < 0 THEN 'Transaction debits'
      WHEN t.amount > 0 THEN 'Transaction credits' ELSE 'Zero-value transactions' END)) AS v(name)
    GROUP BY name
    ORDER BY name`,
      [asOf.toISOString().replace("T", " ").replace("Z", "")],
    )
  ).rows;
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

export function sokoBotCatchUpGate(db: Client, { shared }: Layout) {
  return zeroGate(
    db,
    "Soko Bot Network catch-up",
    `
    SELECT
      (SELECT count(*) FROM ${qualified(shared, "soko_bot_turn")}
        WHERE "network" IS NULL) AS soko_bot_turn,
      (SELECT count(*) FROM ${qualified(shared, "soko_bot_delegation")}
        WHERE "network" IS NULL AND "jobId" IS NOT NULL) AS soko_bot_delegation,
      (SELECT count(*) FROM ${qualified(shared, "soko_bot_schedule")}
        WHERE "network" IS NULL AND "jobId" IS NOT NULL) AS soko_bot_schedule
  `,
  );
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
