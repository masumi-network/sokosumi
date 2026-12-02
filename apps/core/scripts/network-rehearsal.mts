// Run from the repository root with NETWORK_REHEARSAL_URL set to the isolated database:
// pnpm --dir apps/core exec tsx scripts/network-rehearsal.mts run --allow-host HOST --output-dir PATH
// Uses the same SELECT as Core's list.
import process from "node:process";
import { PrismaRaw } from "@sokosumi/database/client";
import {
  type HistoryGate,
  rehearse,
  reportError,
} from "@sokosumi/database/network-rehearsal";
import {
  configureSqlTables,
  createSqlTables,
} from "@sokosumi/database/sql-tables";
import { LIMITS } from "../src/config/constants.js";
import {
  type BuildTransactionHistoryParams,
  findTransactionHistoryPage,
  type TransactionHistoryPrismaClient,
} from "../src/lib/credits/history.js";
import {
  NETWORK_TO_SHARED_KEYS,
  SHARED_TO_NETWORK_KEYS,
} from "../src/lib/db/crossing-keys.js";

const expectedCrossingKeys = [
  ...NETWORK_TO_SHARED_KEYS,
  ...SHARED_TO_NETWORK_KEYS,
].map(([child, columns, parent]) => [child, columns, parent] as const);

const historyGate: HistoryGate = async (db) => {
  const { rows: accounts } = await db.query<{
    owner: "personal" | "organization";
    id: string;
    size: string;
    threshold: number;
  }>(`
    WITH volumes AS (
      SELECT CASE WHEN "organizationId" IS NULL THEN 'personal' ELSE 'organization' END AS owner,
        COALESCE("organizationId", "userId") AS id, count(*) AS size
      FROM mainnet."Transaction" WHERE COALESCE("organizationId", "userId") IS NOT NULL
      GROUP BY 1, 2
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY owner ORDER BY size DESC, id COLLATE "C") AS rank
      FROM volumes
    )
    SELECT owner, id, size::text, current_setting('jit_above_cost')::float8 AS threshold
    FROM ranked WHERE rank <= 5 ORDER BY owner, rank
  `);
  if (!accounts.length) {
    return [
      {
        name: "Transaction History plans",
        pass: false,
        detail: "Expected at least one funded account to explain. Found zero.",
      },
    ];
  }

  const layout = {
    shared: "shared",
    mainnet: "mainnet",
    preprod: "preprod",
    preprodOn: false,
  };
  const restore = configureSqlTables(layout);
  try {
    const sqlTables = createSqlTables(layout);
    const checks = [];
    for (const [index, account] of accounts.entries()) {
      let cost = Number.NaN;
      const explainClient: TransactionHistoryPrismaClient = {
        $queryRaw<T>(
          strings: TemplateStringsArray | PrismaRaw.Sql,
          ...values: unknown[]
        ): PrismaRaw.PrismaPromise<T> {
          const sql = Array.isArray(strings)
            ? PrismaRaw.sql(strings, ...values)
            : (strings as PrismaRaw.Sql);
          const explain = db
            .query<{
              "QUERY PLAN": { Plan: { "Total Cost": number } }[];
            }>(`EXPLAIN (FORMAT JSON) ${sql.text}`, sql.values)
            .then(({ rows }) => {
              cost = rows[0]["QUERY PLAN"][0].Plan["Total Cost"];
              return [] as T;
            });
          return Object.defineProperty(explain, Symbol.toStringTag, {
            value: "PrismaPromise",
          }) as PrismaRaw.PrismaPromise<T>;
        },
      };
      const organizationId =
        account.owner === "organization" ? account.id : null;
      // This is passed directly to the SQL builder. No request or Prisma client is opened.
      const billingScope = {
        network: "mainnet",
        networkTable: (name) => sqlTables.netTable("mainnet", name),
      } as BuildTransactionHistoryParams["billingScope"];
      await findTransactionHistoryPage(
        {
          billingScope,
          scope: "workspace",
          userContext: {
            source: "context",
            userId: account.id,
            organizationId,
          },
          workspaceContext: {
            workspaceId: "",
            userId: organizationId ? null : account.id,
            organizationId,
          },
        },
        { take: LIMITS.DEFAULT_PAGINATION_LIMIT },
        explainClient,
      );
      checks.push({
        name: `Transaction History plan ${index + 1} (${account.owner}, ${account.size} transactions)`,
        pass: cost < account.threshold,
        detail: `Expected cost below jit_above_cost ${account.threshold}. Observed ${cost}.`,
      });
    }
    return checks;
  } finally {
    restore();
  }
};

process.exitCode = await rehearse(
  process.argv.slice(2),
  process.env.NETWORK_REHEARSAL_URL,
  { historyGate, expectedCrossingKeys },
).catch(reportError);
