import { readdir, readFile } from "node:fs/promises";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
  let writerPid: number;

  beforeAll(async () => {
    const source =
      process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
    if (!source) throw new Error("Missing test database");
    copy = await copyPostgresTestDatabase(source, "task_event_pick_test");
    db = new Client({ connectionString: copy.url });
    await db.connect();
    writerPid = (await db.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    await db.query("SET lock_timeout = '137ms'");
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

  const shared = `"${names.DATABASE_SCHEMA_SHARED}"`;

  async function insertCharge(id: string, client = db) {
    await client.query(
      `INSERT INTO ${shared}."user"(id,name,email,"updatedAt","createdAt","emailVerified") VALUES($1,$1,$2,now(),now(),false)`,
      [id, id + "@example.invalid"],
    );
    await client.query(
      `INSERT INTO ${shared}.workspace(id,"updatedAt","userId") VALUES($1::uuid,now(),$2)`,
      [id, id],
    );
    await client.query(
      `INSERT INTO ${shared}.task(id,"updatedAt","workspaceId",name) VALUES($1,now(),$2::uuid,$1)`,
      [id, id],
    );
    await client.query(
      `INSERT INTO ${debit}(id,"updatedAt",amount) VALUES($1,now(),-17)`,
      [id],
    );
    await client.query(
      `INSERT INTO ${event}(id,"updatedAt","taskId",network,cents) VALUES($1,now(),$1,'mainnet',19)`,
      [id],
    );
    await client.query(
      `INSERT INTO ${link}("taskEventId",network,"transactionId") VALUES($1,'mainnet',$1)`,
      [id],
    );
  }

  it.each(["debit", "event", "task"] as const)(
    "reconciles the charge and Task History after deleting its %s",
    async (deleted) => {
      const id = uuidv7();
      await db.query("BEGIN");
      try {
        expect(await catalog()).toEqual([]);
        await insertCharge(id);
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

  async function expectOriginalTimeout() {
    expect((await db.query("SHOW lock_timeout")).rows).toEqual([
      { lock_timeout: "137ms" },
    ]);
  }

  it.runIf(!onSplitLayout).each(["REPEATABLE READ", "SERIALIZABLE"])(
    "refuses %s before touching locked tables and proceeds under READ COMMITTED",
    async (isolation) => {
      const holder = new Client({ connectionString: copy.url });
      await holder.connect();
      try {
        await restoreEventDebitCatalog(db);
        await holder.query("BEGIN");
        await holder.query(
          `LOCK TABLE ${debit}, ${event}, ${link} IN ACCESS EXCLUSIVE MODE`,
        );
        await db.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        // Any attempt to read or lock the protected relations must fail this test.
        await db.query("SET LOCAL statement_timeout = '2s'");
        await expect(db.query(forward)).rejects.toMatchObject({
          code: "55000",
          message: "Debit verification requires READ COMMITTED",
        });
      } finally {
        await db.query("ROLLBACK");
        await holder.end();
      }
      await expectOriginalTimeout();
      expect(await catalog()).toEqual([{ attname: "transactionId" }]);
      await db.query("BEGIN ISOLATION LEVEL READ COMMITTED");
      try {
        await db.query(forward);
        expect(await catalog()).toEqual([]);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    },
  );

  it.runIf(!onSplitLayout).each(["before", "after"])(
    "preserves the timeout when the %s-drop catalog is inconsistent",
    async (stage) => {
      await db.query("BEGIN");
      try {
        if (stage === "before") {
          await restoreEventDebitCatalog(db);
          await db.query('DROP INDEX public."taskEvent_transactionId_idx"');
        } else {
          await db.query(
            'CREATE INDEX "taskEvent_transactionId_idx" ON public."taskEvent" (id)',
          );
        }
        await db.query("SAVEPOINT inconsistent");
        await expect(db.query(forward)).rejects.toMatchObject({
          code: "55000",
        });
        await db.query("ROLLBACK TO inconsistent");
        await expectOriginalTimeout();
      } finally {
        await db.query("ROLLBACK");
      }
    },
  );

  it.runIf(!onSplitLayout).each([debit, event])(
    "preserves the old catalog when a reader of %s outlasts all attempts",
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
        await expectOriginalTimeout();
        expect(await catalog()).toEqual([{ attname: "transactionId" }]);
      } finally {
        await holder.end();
      }
      await db.query(forward);
      await expectOriginalTimeout();
      await db.query(forward);
      await expectOriginalTimeout();
      expect(await catalog()).toEqual([]);
    },
    30_000,
  );

  function runForward() {
    return db.query(forward).then(
      () => null,
      (error: Error) => error,
    );
  }

  async function expectRetrySleep(watch: Client, pid: number) {
    const activity = await vi.waitUntil(
      async () => {
        await watch.query("SELECT pg_stat_clear_snapshot()");
        const { rows } = await watch.query<{ wait_event: string }>(
          `SELECT wait_event FROM pg_stat_activity WHERE pid = $1 AND state = 'active'
         AND (wait_event_type = 'Lock' OR wait_event = 'PgSleep')`,
          [pid],
        );
        return rows[0];
      },
      { interval: 5, timeout: 5000 },
    );
    expect(activity.wait_event).toBe("PgSleep");
  }

  it.runIf(!onSplitLayout)(
    "admits readers and a link-only charge between attempts and retires the column after release",
    async () => {
      const holder = new Client({ connectionString: copy.url });
      const reader = new Client({ connectionString: copy.url });
      await holder.connect();
      await reader.connect();
      try {
        await restoreEventDebitCatalog(db);
        await holder.query("BEGIN");
        await holder.query(`LOCK TABLE ${event} IN ACCESS SHARE MODE`);
        const applying = runForward();
        await expectRetrySleep(reader, writerPid);
        await reader.query("BEGIN");
        await reader.query(
          `SELECT (SELECT count(*) FROM ${debit}), (SELECT count(*) FROM ${event})`,
        );
        const { rows } = await reader.query(
          `SELECT pid = pg_backend_pid() AS reader, mode, granted, pg_blocking_pids(pid) AS blockers
           FROM pg_locks WHERE pid IN (pg_backend_pid(), $1) AND relation IN ($2::regclass, $3::regclass)`,
          [writerPid, debit, event],
        );
        expect(rows).toEqual(
          Array(2).fill({
            reader: true,
            mode: "AccessShareLock",
            granted: true,
            blockers: [],
          }),
        );
        await insertCharge(uuidv7(), reader);
        await reader.query("SELECT pg_sleep(2); COMMIT");
        await holder.query("COMMIT");
        expect(await applying).toBeNull();
        await expectOriginalTimeout();
        expect(await catalog()).toEqual([]);
      } finally {
        await holder.end();
        await reader.end();
      }
    },
    30_000,
  );

  it
    .runIf(!onSplitLayout)
    .each([
      "new value with a matching link",
      "new value without a link",
      "replacement value with equal counts",
      "changed debit on the verified link",
    ])("preserves the column after a concurrent %s", async (change) => {
    const holder = new Client({ connectionString: copy.url });
    await holder.connect();
    try {
      await restoreEventDebitCatalog(db);
      const oldId = uuidv7();
      const newId = uuidv7();
      await insertCharge(oldId);
      await insertCharge(newId);
      if (
        change === "new value with a matching link" ||
        change === "new value without a link"
      )
        await db.query(`DELETE FROM ${event} WHERE id=$1`, [newId]);
      await db.query(`UPDATE ${event} SET "transactionId"=id WHERE id=$1`, [
        oldId,
      ]);
      await holder.query("BEGIN");
      await holder.query(`LOCK TABLE ${event} IN ACCESS SHARE MODE`);
      const applying = runForward();
      await expectRetrySleep(holder, writerPid);
      if (change === "changed debit on the verified link") {
        await holder.query(
          `UPDATE ${link} SET "transactionId"=$2 WHERE "taskEventId"=$1`,
          [oldId, newId],
        );
      } else if (change === "replacement value with equal counts") {
        await holder.query(
          `UPDATE ${event} SET "transactionId"=CASE WHEN id=$2 THEN id END WHERE id IN ($1,$2)`,
          [oldId, newId],
        );
      } else {
        await holder.query(
          `INSERT INTO ${event}(id,"updatedAt","taskId",network,cents,"transactionId")
           VALUES($1,now(),$1,'mainnet',19,$1)`,
          [newId],
        );
        if (change === "new value with a matching link")
          await holder.query(
            `INSERT INTO ${link} ("taskEventId",network,"transactionId") VALUES ($1,'mainnet',$1)`,
            [newId],
          );
      }
      await holder.query("COMMIT");
      expect(await applying).toMatchObject({
        code: "55000",
        message: "Task event debit evidence changed after verification",
      });
      await expectOriginalTimeout();
      expect(await catalog()).toEqual([{ attname: "transactionId" }]);
      if (
        change === "new value without a link" ||
        change === "changed debit on the verified link"
      )
        await expect(db.query(forward)).rejects.toMatchObject({
          code: "55000",
          message: "A Task event debit has no matching Mainnet link",
        });
      await db.query(
        `UPDATE ${event} SET "transactionId"=NULL WHERE "taskId" = ANY($1)`,
        [[oldId, newId]],
      );
      await db.query(forward);
    } finally {
      await holder.end();
    }
  });
});
