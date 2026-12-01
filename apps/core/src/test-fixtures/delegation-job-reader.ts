import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { expect } from "vitest";
import { testSchemaNames } from "@/test/split-layout";
import { delegation } from "./delegation-job";

/** Execute the driver's statement, including write predicates, with only the delegation reader's columns. */
export async function checkDelegationReader(
  db: Client,
  statements: { text: string; values: unknown[] }[],
) {
  expect(statements.length).toBeGreaterThan(0);
  const role = `"delegation_reader_${randomUUID()}"`;
  const layout = testSchemaNames();
  const schemas = [
    ...new Set([
      layout.DATABASE_SCHEMA_SHARED,
      layout.DATABASE_SCHEMA_MAINNET,
      layout.DATABASE_SCHEMA_PREPROD,
    ]),
  ];
  // Limit grants to the tables in these readers. Concurrent fixtures have separate roles.
  const allowedTables = [
    "soko_bot_delegation_job",
    "soko_bot_turn",
    "soko_bot",
    "soko_bot_tool_call",
    "soko_bot_watch",
    "soko_bot_event_inbox",
    "soko_bot_schedule",
    "soko_bot_schedule_run",
    "soko_bot_schedule_run_change",
    "soko_bot_usage",
    "task",
    "taskEvent",
    "task_event_charge",
    "Job",
    "jobEvent",
    "Transaction",
    "blob",
    "file_resource",
  ];
  await db.query("BEGIN");
  try {
    await db.query(`CREATE ROLE ${role} NOLOGIN`);
    const tables = await db.query<{ name: string }>(
      `SELECT format('%I.%I', n.nspname, c.relname) AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1) AND c.relname=ANY($2) AND c.relkind='r' ORDER BY c.oid`,
      [schemas, allowedTables],
    );
    const columns = await db.query<{ names: string }>(
      `SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) AS names FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND attname <> 'jobId'`,
      [delegation],
    );
    const schemaNames = await db.query<{ names: string }>(
      `SELECT string_agg(quote_ident(nspname), ', ' ORDER BY nspname) AS names FROM pg_namespace WHERE nspname=ANY($1)`,
      [schemas],
    );
    await db.query(
      `GRANT USAGE ON SCHEMA ${schemaNames.rows[0].names} TO ${role}`,
    );
    await db.query(
      `GRANT SELECT ON ${tables.rows.map((r) => r.name).join(", ")} TO ${role}`,
    );
    await db.query(
      `GRANT SELECT (${columns.rows[0].names}), UPDATE (outcome,error,"updatedAt") ON ${delegation} TO ${role}`,
    );
    const scheduleSchema = layout.DATABASE_SCHEMA_MAINNET;
    await db.query(
      `GRANT UPDATE,DELETE ON "${scheduleSchema}"."soko_bot_schedule" TO ${role}`,
    );
    await db.query(
      `GRANT DELETE ON "${scheduleSchema}"."soko_bot_schedule_run_change" TO ${role}`,
    );
    await db.query(`SET LOCAL ROLE ${role}`);
    const access = await db.query<{ can_read: boolean }>(
      `SELECT has_column_privilege(current_user,$1,'jobId','SELECT') AS can_read`,
      [delegation],
    );
    expect(access.rows[0].can_read).toBe(false);
    for (const stmt of statements) await db.query(stmt.text, stmt.values);
  } finally {
    await db.query("ROLLBACK");
  }
}
