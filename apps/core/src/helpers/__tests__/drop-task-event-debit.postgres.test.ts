import { readdir, readFile } from "node:fs/promises";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { restoreEventDebitCatalog } from "@/test/historical-task-event-database";
import { copyPostgresTestDatabase } from "@/test/postgres-database-copy";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";
const names = testSchemaNames();
const event = `"${names.DATABASE_SCHEMA_SHARED}"."taskEvent"`;
const link = `"${names.DATABASE_SCHEMA_MAINNET}".task_event_charge`;
const debit = `"${names.DATABASE_SCHEMA_MAINNET}"."Transaction"`;
const history = `"${names.DATABASE_SCHEMA_SHARED}".history`;

describe.runIf(enabled)("Task event debits on the current catalog", () => {
  let db: Client;
  let copy: Awaited<ReturnType<typeof copyPostgresTestDatabase>>;
  let forward: string;

  beforeAll(async () => {
    const source =
      process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
    if (!source) throw new Error("Missing test database");
    copy = await copyPostgresTestDatabase(source, "task_event_pick_test");
    db = new Client({ connectionString: copy.url });
    await db.connect();
    const migrations = new URL(
      "../../../../../packages/database/prisma/migrations/",
      import.meta.url,
    );
    const folders = (await readdir(migrations)).filter((name) =>
      name.endsWith("_drop_task_event_transaction_id"),
    );
    expect(folders).toHaveLength(1);
    forward = await readFile(
      new URL(`${folders[0]}/migration.sql`, migrations),
      "utf8",
    );
  });

  afterAll(async () => {
    await db?.end();
    await copy?.drop();
  });

  async function catalog() {
    return (
      await db.query(
        `SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass
      AND attname='transactionId' AND NOT attisdropped`,
        [event],
      )
    ).rows;
  }

  it.each(["debit", "event", "task"] as const)(
    "reconciles the charge and Task History after deleting its %s",
    async (deleted) => {
      const id = uuidv7();
      await db.query("BEGIN");
      try {
        expect(await catalog()).toEqual([]);
        const shared = `"${names.DATABASE_SCHEMA_SHARED}"`;
        await db.query(
          `INSERT INTO ${shared}."user"(id,name,email,"updatedAt","createdAt","emailVerified") VALUES($1,$1,$2,now(),now(),false)`,
          [id, id + "@example.invalid"],
        );
        await db.query(
          `INSERT INTO ${shared}.workspace(id,"updatedAt","userId") VALUES($1::uuid,now(),$2)`,
          [id, id],
        );
        await db.query(
          `INSERT INTO ${shared}.task(id,"updatedAt","workspaceId",name) VALUES($1,now(),$2::uuid,$1)`,
          [id, id],
        );
        await db.query(
          `INSERT INTO ${debit}(id,"updatedAt",amount) VALUES($1,now(),-17)`,
          [id],
        );
        await db.query(
          `INSERT INTO ${event}(id,"updatedAt","taskId",network,cents) VALUES($1,now(),$1,'mainnet',19)`,
          [id],
        );
        await db.query(
          `INSERT INTO ${link}("taskEventId",network,"transactionId") VALUES($1,'mainnet',$1)`,
          [id],
        );
        const amount = async () =>
          (
            await db.query(
              `SELECT amount::text FROM ${history} WHERE kind='TASK' AND "entityId"=$1`,
              [id],
            )
          ).rows;
        expect(await amount()).toEqual([{ amount: "17" }]);
        const twin = `"${names.DATABASE_SCHEMA_PREPROD}"."Transaction"`;
        if (onSplitLayout)
          await db.query(
            `INSERT INTO ${twin}(id,"updatedAt",amount) VALUES($1,now(),-99)`,
            [id],
          );
        const target = { debit, event, task: `${shared}.task` }[deleted];
        await db.query(`DELETE FROM ${target} WHERE id=$1`, [id]);
        expect(
          (
            await db.query(
              `SELECT network,cents::text FROM ${event} WHERE id=$1`,
              [id],
            )
          ).rows,
        ).toEqual(
          deleted === "debit" ? [{ network: "mainnet", cents: "19" }] : [],
        );
        expect(
          (
            await db.query(`SELECT amount::text FROM ${debit} WHERE id=$1`, [
              id,
            ])
          ).rows,
        ).toEqual(deleted === "debit" ? [] : [{ amount: "-17" }]);
        if (onSplitLayout)
          expect(
            (
              await db.query(`SELECT amount::text FROM ${twin} WHERE id=$1`, [
                id,
              ])
            ).rows,
          ).toEqual([{ amount: "-99" }]);
        expect(
          (await db.query(`SELECT FROM ${link} WHERE "taskEventId"=$1`, [id]))
            .rows,
        ).toEqual([]);
        expect(await amount()).toEqual(
          deleted === "task" ? [] : [{ amount: "0" }],
        );
      } finally {
        await db.query("ROLLBACK");
      }
    },
  );

  it.runIf(!onSplitLayout)(
    "requires the original debit index before retiring the column",
    async () => {
      await db.query("BEGIN");
      try {
        await restoreEventDebitCatalog(db);
        await db.query('DROP INDEX public."taskEvent_transactionId_idx"');
        await expect(db.query(forward)).rejects.toMatchObject({
          code: "55000",
        });
      } finally {
        await db.query("ROLLBACK");
      }
    },
  );

  it.runIf(!onSplitLayout).each(['public."Transaction"', 'public."taskEvent"'])(
    "refuses a reader of %s before changing the catalog",
    async (table) => {
      const holder = new Client({ connectionString: copy.url });
      await holder.connect();
      try {
        await restoreEventDebitCatalog(db);
        await holder.query("BEGIN");
        await holder.query(`LOCK TABLE ${table} IN ACCESS SHARE MODE`);
        await expect(db.query(forward)).rejects.toMatchObject({
          code: "55P03",
        });
        expect(await catalog()).toEqual([{ attname: "transactionId" }]);
      } finally {
        await holder.end();
      }
      await db.query(forward);
      await db.query(forward);
      expect(await catalog()).toEqual([]);
    },
  );
});
