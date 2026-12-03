import { Client, Pool } from "pg";
import { afterAll, vi } from "vitest";

import { copyPostgresTestDatabase } from "./postgres-database-copy";
import { onSplitLayout, testSchemaNames } from "./split-layout";

/** The historical charge tests seed their own values on an empty private copy. */
export async function restoreEventDebitCatalog(db: Client) {
  const { DATABASE_SCHEMA_SHARED, DATABASE_SCHEMA_MAINNET } = testSchemaNames();
  const event = `"${DATABASE_SCHEMA_SHARED}"."taskEvent"`;
  await db.query(`
    ALTER TABLE ${event} ADD COLUMN "transactionId" text;
    CREATE INDEX "taskEvent_transactionId_idx" ON ${event} ("transactionId");
    ${
      onSplitLayout
        ? ""
        : `ALTER TABLE ${event} ADD CONSTRAINT "taskEvent_transactionId_fkey"
      FOREIGN KEY ("transactionId") REFERENCES "${DATABASE_SCHEMA_MAINNET}"."Transaction"(id)
      ON DELETE SET NULL ON UPDATE CASCADE;`
    }
  `);
}

export async function copyHistoricalTaskEventDatabase(
  source: string,
  prefix: "task_event_pick_test" | "task_readers_test",
) {
  const copy = await copyPostgresTestDatabase(source, prefix);
  const db = new Client({ connectionString: copy.url });
  try {
    await db.connect();
    await restoreEventDebitCatalog(db);
  } catch (error) {
    await db.end();
    await copy.drop();
    throw error;
  }
  await db.end();
  return copy;
}

/** Called before importing Core so its connection pool uses the historical catalog. */
export async function useHistoricalTaskEventDatabase() {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (
    process.env.RUN_DATABASE_INTEGRATION_TESTS !== "true" ||
    !source?.startsWith("postgres")
  )
    return;
  const copy = await copyHistoricalTaskEventDatabase(
    source,
    "task_event_pick_test",
  );
  vi.stubEnv("DATABASE_URL", copy.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
  // Core owns the pool outside of Prisma. Drain pools for this copy before dropping it.
  const pools = new Set<Pool>();
  const emit = Pool.prototype.emit;
  Pool.prototype.emit = function (this: Pool, event, ...args) {
    if (event === "connect" && this.options.connectionString === copy.url)
      pools.add(this);
    return emit.call(this, event, ...args);
  };
  afterAll(async () => {
    Pool.prototype.emit = emit;
    await Promise.all(
      [...pools].filter((pool) => !pool.ending).map((pool) => pool.end()),
    );
    await copy.drop();
  });
}
