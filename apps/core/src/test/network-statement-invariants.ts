import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { expect } from "vitest";
import tables from "../../../../packages/database/prisma/network-tables.json" with {
  type: "json",
};
import { onSplitLayout, testSchemaNames } from "./split-layout";
import { planOf } from "./statement-log";

const networkTables = new Set([
  ...Object.values(tables.network),
  ...tables.networkJoinTables,
]);
const sharedTables = new Set(Object.values(tables.shared));
const controls = new Set([
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
  "SET TRANSACTION ISOLATION LEVEL READ COMMITTED",
  "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
  // withFixtureSchemas sets this only inside the mocked seller fixture transaction.
  'SET LOCAL SEARCH_PATH TO "PUBLIC"',
  'SET LOCAL SEARCH_PATH TO "SHARED", "MAINNET"',
]);
interface Recording {
  texts: readonly string[];
  statements: readonly (readonly unknown[])[];
  clients: readonly unknown[];
}

/**
 * Plan each distinct SQL text once, in this file's own database, without executing it.
 * Function bodies, triggers and FK actions need review; planning evaluates immutable/stable calls.
 */
export function networkStatementInspector() {
  const cache = new Map<string, Awaited<ReturnType<typeof planOf>>>();
  let database: string | undefined;
  return async (recording: Recording, network: "mainnet" | "preprod") => {
    if (database !== process.env.DATABASE_URL) {
      cache.clear();
      database = process.env.DATABASE_URL;
    }
    let client: Client | undefined;
    try {
      const names = testSchemaNames();
      const networkSchema =
        network === "mainnet"
          ? names.DATABASE_SCHEMA_MAINNET
          : names.DATABASE_SCHEMA_PREPROD;
      const open = new Map<unknown, number>();
      let nextTransaction = 0;
      const entries = [];
      for (const [index, text] of recording.texts.entries()) {
        const recordedClient = recording.clients[index];
        const control = text.trim().toUpperCase();
        if (control === "BEGIN") open.set(recordedClient, nextTransaction++);
        if (controls.has(control)) {
          if (control === "COMMIT" || control === "ROLLBACK")
            open.delete(recordedClient);
          continue;
        }
        let plan = cache.get(text);
        if (!plan) {
          try {
            if (!client) {
              client = new Client({ connectionString: database });
              await client.connect();
            }
            plan = await planOf(process.env.DATABASE_URL!, text, {
              requireQualified: true,
              client,
            });
          } catch (cause) {
            throw new Error(
              `Cannot classify statement: ${String(cause)}. Qualify its table/type with the owning schema; add a new non-query control to network-statement-invariants.ts only if PostgreSQL cannot EXPLAIN it. SQL: ${text}`,
              { cause },
            );
          }
          cache.set(text, plan);
        }
        for (const relation of [...plan.reads, ...plan.writes]) {
          const dot = relation.indexOf(".");
          const schema = relation.slice(0, dot);
          const table = relation.slice(dot + 1);
          const expected = networkTables.has(table)
            ? networkSchema
            : sharedTables.has(table)
              ? names.DATABASE_SCHEMA_SHARED
              : undefined;
          expect(
            expected,
            `Unclassified relation ${relation}: add ${table} to prisma/network-tables.json's network or shared inventory`,
          ).toBeDefined();
          expect(schema, `${network} statement reaches ${relation}`).toBe(
            expected,
          );
        }
        entries.push({
          index,
          transaction: open.get(recordedClient),
          values: recording.statements[index] ?? [],
          ...plan,
        });
      }
      return entries;
    } finally {
      await client?.end();
    }
  };
}

const inspectParity = networkStatementInspector();

const pendingMissingTable = {
  reason: "pending slice 29-5 B",
  splitRelation: "shared.task_x402_payment",
  files: [
    "src/lib/credits/refund.postgres.test.ts",
    "src/services/task-x402-payment-spend.postgres.test.ts",
    "src/routes/v1/coworker-payment-network.postgres.test.ts",
  ],
};
const usedExceptions = new Set<string>();

function currentFile() {
  return relative(
    fileURLToPath(new URL("../..", import.meta.url)),
    expect.getState().testPath!,
  );
}

/** Capture the driver's undefined_table (Prisma P2021) without adding it to a fixture. */
export function rememberMissingTable(entry: { text: string }, error: unknown) {
  if (error instanceof Error && "code" in error && error.code === "42P01")
    Object.defineProperty(entry, "missingTableError", { value: error.message });
}

export function expectPendingMissingTableUsed() {
  expect(
    usedExceptions.has(currentFile()),
    `Remove the unused ${pendingMissingTable.splitRelation} exception for ${currentFile()} (${pendingMissingTable.reason})`,
  ).toBe(true);
}

/** Inspect raw driver text before fixture adapters normalize, hash or discard it. */
export async function inspectParityStatements(
  log: readonly (string | { text: string; missingTableError?: string })[],
  network: "mainnet" | "preprod" = "mainnet",
) {
  const texts = new Set<string>();
  let usedMissingTable = false;
  for (const entry of log) {
    if (
      typeof entry !== "string" &&
      onSplitLayout &&
      entry.missingTableError ===
        `relation "${pendingMissingTable.splitRelation}" does not exist` &&
      pendingMissingTable.files.includes(currentFile())
    ) {
      // Plan against the existing Network table so all other relations are still inspected.
      const names = testSchemaNames();
      const schema =
        network === "mainnet"
          ? names.DATABASE_SCHEMA_MAINNET
          : names.DATABASE_SCHEMA_PREPROD;
      texts.add(
        entry.text
          .replaceAll(
            '"shared"."task_x402_payment"',
            `"${schema}"."task_x402_payment"`,
          )
          .replaceAll(
            '::text AS "shared"."TaskX402PaymentStatus"',
            `::text AS "${schema}"."TaskX402PaymentStatus"`,
          ),
      );
      usedMissingTable = true;
    } else {
      texts.add(typeof entry === "string" ? entry : entry.text);
    }
  }
  await inspectParity(
    { texts: [...texts], clients: [], statements: [] },
    network,
  );
  if (usedMissingTable) usedExceptions.add(currentFile());
}

export type InspectedStatements = Awaited<
  ReturnType<ReturnType<typeof networkStatementInspector>>
>;

/** Only the row-lock fence and the writes it protects must retain their order. */
export function expectFencedWrites(
  entries: InspectedStatements,
  fence: string,
  protectedTables: string[],
) {
  const locks = entries.filter((entry) => entry.locks.includes(fence));
  expect(locks.length, `Missing row-lock fence on ${fence}`).toBeGreaterThan(0);
  const writes = entries.filter((entry) =>
    entry.writes.some((table) => protectedTables.includes(table)),
  );
  expect(
    writes.length,
    `Missing protected write to ${protectedTables.join(", ")}`,
  ).toBeGreaterThan(0);
  for (const write of writes) {
    expect(
      locks.some(
        (lock) =>
          lock.index < write.index &&
          lock.transaction !== undefined &&
          lock.transaction === write.transaction,
      ),
      `Write to ${write.writes.join(", ")} at statement ${write.index} precedes its ${fence} fence in the same transaction`,
    ).toBe(true);
  }
}

/** Claim acquisition and release surround the work; unrelated reads may move freely. */
export function expectScheduleLease(
  entries: InspectedStatements,
  schema: string,
) {
  const runTable = `${schema}.soko_bot_schedule_run`;
  const claims = entries.filter((entry) =>
    entry.modifies.some(
      ({ operation, table }) => operation === "Insert" && table === runTable,
    ),
  );
  expect(
    claims.length,
    `Missing claim/lease acquisition on ${runTable}`,
  ).toBeGreaterThan(0);
  const releases = entries.filter(
    (entry) =>
      entry.modifies.some(
        ({ operation, table }) => operation === "Update" && table === runTable,
      ) &&
      entry.values.includes("COMPLETED") &&
      entry.values.includes(null),
  );
  expect(
    releases.length,
    `Missing completed-run lease release on ${runTable}`,
  ).toBeGreaterThan(0);
  const turns = entries.filter((entry) =>
    entry.writes.some((table) => table.endsWith(".soko_bot_turn")),
  );
  expect(
    turns.every((turn) => claims.some((claim) => claim.index < turn.index)),
    "Turn write precedes claim/lease acquisition",
  ).toBe(true);
  for (const claim of claims) {
    const fence = entries.filter(
      (entry) =>
        entry.transaction === claim.transaction && entry.index <= claim.index,
    );
    expectFencedWrites(fence, `${schema}.soko_bot_schedule`, [
      `${schema}.soko_bot_schedule`,
      runTable,
    ]);
    expect(
      releases.some((release) => release.index > claim.index),
      `Lease release precedes claim on ${runTable}`,
    ).toBe(true);
    const firstTurn = entries.find(
      (entry) =>
        entry.index > claim.index &&
        entry.writes.some((table) => table.endsWith(".soko_bot_turn")),
    );
    expect(firstTurn, "Missing turn protected by schedule lease").toBeDefined();
  }
}
