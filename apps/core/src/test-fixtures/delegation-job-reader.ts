import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { expect } from "vitest";
import { testSchemaNames } from "@/test/split-layout";
import { delegation } from "./delegation-job";

export async function grantDelegationRole(db: Client, role: string) {
  const layout = testSchemaNames();
  const schemas = [
    ...new Set([
      layout.DATABASE_SCHEMA_SHARED,
      layout.DATABASE_SCHEMA_MAINNET,
      layout.DATABASE_SCHEMA_PREPROD,
    ]),
  ];
  const {
    rows: [grants],
  } = await db.query<{ schemas: string; tables: string; columns: string }>(
    `
    SELECT (SELECT string_agg(quote_ident(nspname), ', ') FROM pg_namespace WHERE nspname=ANY($1)) AS schemas,
      (SELECT string_agg(format('%I.%I', nspname, relname), ', ') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE nspname=ANY($1) AND relkind IN ('r','p') AND c.oid<>$2::regclass) AS tables,
      (SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute
       WHERE attrelid=$2::regclass AND attnum>0 AND NOT attisdropped AND attname<>'jobId') AS columns`,
    [schemas, delegation],
  );
  await db.query(`CREATE ROLE ${role} NOLOGIN`);
  await db.query(`GRANT USAGE ON SCHEMA ${grants.schemas} TO ${role}`);
  await db.query(
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${grants.schemas} TO ${role}`,
  );
  await db.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ${grants.tables} TO ${role}`,
  );
  await db.query(
    `GRANT DELETE, SELECT (${grants.columns}), INSERT (${grants.columns}), UPDATE (${grants.columns}) ON ${delegation} TO ${role}`,
  );
}

export const delegationRole = () => `"delegation_reader_${randomUUID()}"`;

/** Execute the driver's statement, including write predicates, with only the delegation reader's columns. */
export async function checkDelegationReader(
  db: Client,
  statements: { text: string; values: unknown[] }[],
  historical = false,
) {
  expect(statements.length).toBeGreaterThan(0);
  const role = delegationRole();
  await db.query(historical ? "SAVEPOINT historical_reader" : "BEGIN");
  try {
    await grantDelegationRole(db, role);
    await db.query(`SET LOCAL ROLE ${role}`);
    if (historical) {
      const access = await db.query(
        `SELECT privilege,has_column_privilege(current_user,$1,'jobId',privilege) AS retired,
      has_column_privilege(current_user,$1,'outcome',privilege) AS ordinary FROM unnest(ARRAY['SELECT','INSERT','UPDATE']) privilege`,
        [delegation],
      );
      expect(access.rows).toHaveLength(3);
      for (const row of access.rows)
        expect(row).toMatchObject({ retired: false, ordinary: true });
    } else {
      await db.query(`SELECT * FROM ${delegation} LIMIT 0`);
    }
    for (const statement of [
      ...(historical ? [`SELECT * FROM ${delegation} LIMIT 0`] : []),
      `SELECT "jobId" FROM ${delegation} LIMIT 0`,
      `UPDATE ${delegation} SET "jobId"=NULL WHERE false`,
      `INSERT INTO ${delegation} ("jobId") SELECT NULL WHERE false`,
    ]) {
      await db.query("SAVEPOINT old_column");
      await expect(db.query(statement)).rejects.toMatchObject({
        code: historical ? "42501" : "42703",
      });
      await db.query("ROLLBACK TO old_column");
    }
    for (const stmt of statements) await db.query(stmt.text, stmt.values);
  } finally {
    await db.query(historical ? "ROLLBACK TO historical_reader" : "ROLLBACK");
  }
}
