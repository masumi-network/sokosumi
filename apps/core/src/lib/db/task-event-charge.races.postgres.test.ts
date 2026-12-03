import { setTimeout as sleep } from "node:timers/promises";

import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  await useHistoricalTaskEventDatabase();
});

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

// Ticket 54, slice 1: a writer of a charge link that commits late against a
// deleter of its parent, on two real connections. Each run commits its rows
// and removes them afterwards, so it needs the database to itself (CI's one
// database per worker) or this file alone.
const ON_POSTGRES =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const names = testSchemaNames();
const shared = (name: string) => `"${names.DATABASE_SCHEMA_SHARED}"."${name}"`;
const mainnet = (name: string) =>
  `"${names.DATABASE_SCHEMA_MAINNET}"."${name}"`;
const preprod = (name: string) =>
  `"${names.DATABASE_SCHEMA_PREPROD}"."${name}"`;

type Order =
  | "writer commits after the deleter's snapshot"
  | "writer in flight"
  | "deleter first";
type Level = "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";
type Parent = "debit" | "event";
const ORDERS: Order[] = [
  "writer commits after the deleter's snapshot",
  "writer in flight",
  "deleter first",
];
const LEVELS: Level[] = ["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"];

interface Ids {
  user: string;
  workspace: string;
  task: string;
  event: string;
  debit: string;
}

interface Schedule {
  /** The writer's statement: it names the parent. */
  write: (ids: Ids) => [string, unknown[]];
  /** The deleter's statement on the parent. */
  remove: (ids: Ids) => [string, unknown[]];
  /** This run's rows that name a parent that is gone; $1 is its event. */
  orphans: string;
}

const LINK: Record<Parent, Schedule> = {
  debit: {
    write: (ids) => [
      `INSERT INTO ${mainnet("task_event_charge")} ("taskEventId", network, "transactionId") VALUES ($1, 'mainnet', $2)`,
      [ids.event, ids.debit],
    ],
    remove: (ids) => [
      `DELETE FROM ${mainnet("Transaction")} WHERE id = $1`,
      [ids.debit],
    ],
    orphans: `SELECT count(*)::int AS n FROM ${mainnet("task_event_charge")} c
      WHERE c."taskEventId" = $1
        AND NOT EXISTS (SELECT FROM ${mainnet("Transaction")} t WHERE t.id = c."transactionId")`,
  },
  event: {
    write: (ids) => [
      `INSERT INTO ${mainnet("task_event_charge")} ("taskEventId", network, "transactionId") VALUES ($1, 'mainnet', $2)`,
      [ids.event, ids.debit],
    ],
    remove: (ids) => [
      `DELETE FROM ${shared("taskEvent")} WHERE id = $1`,
      [ids.event],
    ],
    orphans: `SELECT count(*)::int AS n FROM ${mainnet("task_event_charge")} c
      WHERE c."taskEventId" = $1 AND NOT EXISTS (SELECT FROM ${shared("taskEvent")} e
        WHERE e.id = c."taskEventId" AND e.network = c.network)`,
  },
};

// The way to a second charge under the pair primary key: move the event's tag
// while its link is written, then link it again under the new tag. The key's
// NO ACTION on update must refuse the move whenever the link survives.
const TAG_CHANGE: Schedule = {
  write: LINK.event.write,
  remove: (ids) => [
    `UPDATE ${shared("taskEvent")} SET network = 'preprod' WHERE id = $1`,
    [ids.event],
  ],
  orphans: LINK.event.orphans,
};

// The key this table replaces in a later slice: the event's own column, ON
// DELETE SET NULL. The split test layout drops it, so today's layout only.
const OLD_COLUMN: Schedule = {
  write: (ids) => [
    `UPDATE ${shared("taskEvent")} SET "transactionId" = $2 WHERE id = $1`,
    [ids.event, ids.debit],
  ],
  remove: (ids) => [
    `DELETE FROM ${mainnet("Transaction")} WHERE id = $1`,
    [ids.debit],
  ],
  orphans: `SELECT count(*)::int AS n FROM ${shared("taskEvent")} e
    WHERE e.id = $1 AND e."transactionId" IS NOT NULL
      AND NOT EXISTS (SELECT FROM ${mainnet("Transaction")} t WHERE t.id = e."transactionId")`,
};

/** "ok", or the SQLSTATE that refused it. */
async function outcome(run: Promise<unknown>) {
  try {
    await run;
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? "error";
  }
}

describe.runIf(ON_POSTGRES)(
  "task_event_charge under writers that commit late",
  () => {
    const clients: Client[] = [];
    let setup: Client;
    let writer: Client;
    let deleter: Client;

    beforeAll(async () => {
      for (let index = 0; index < 3; index++) {
        const client = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await client.connect();
        clients.push(client);
      }
      [setup, writer, deleter] = clients;
    });

    afterAll(async () => {
      for (const client of clients) await client.end();
    });

    async function seed(): Promise<Ids> {
      const ids: Ids = {
        user: uuidv7(),
        workspace: uuidv7(),
        task: uuidv7(),
        event: uuidv7(),
        debit: uuidv7(),
      };
      await setup.query(
        `INSERT INTO ${shared("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Late writer', $1 || '@example.invalid', false, now(), now())`,
        [ids.user],
      );
      await setup.query(
        `INSERT INTO ${shared("workspace")} (id, "updatedAt", "userId") VALUES ($1, now(), $2)`,
        [ids.workspace, ids.user],
      );
      await setup.query(
        `INSERT INTO ${shared("task")} (id, "updatedAt", name, "workspaceId") VALUES ($1, now(), 'Late writer', $2)`,
        [ids.task, ids.workspace],
      );
      await setup.query(
        `INSERT INTO ${shared("taskEvent")} (id, "updatedAt", "taskId", network) VALUES ($1, now(), $2, 'mainnet')`,
        [ids.event, ids.task],
      );
      await setup.query(
        `INSERT INTO ${mainnet("Transaction")} (id, amount, "userId", "updatedAt") VALUES ($1, -1, $2, now())`,
        [ids.debit, ids.user],
      );
      return ids;
    }

    async function cleanUp(ids: Ids) {
      await setup.query(`DELETE FROM ${shared("task")} WHERE id = $1`, [
        ids.task,
      ]);
      await setup.query(`DELETE FROM ${mainnet("Transaction")} WHERE id = $1`, [
        ids.debit,
      ]);
      await setup.query(`DELETE FROM ${shared("workspace")} WHERE id = $1`, [
        ids.workspace,
      ]);
      await setup.query(`DELETE FROM ${shared("user")} WHERE id = $1`, [
        ids.user,
      ]);
    }

    /** The gate: `client`'s statement waits for a lock. */
    async function waitsForALock(client: Client) {
      const pid = (client as unknown as { processID: number }).processID;
      for (let tries = 0; tries < 200; tries++) {
        const { rows } = await setup.query<{ waiting: boolean }>(
          "SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1",
          [pid],
        );
        if (rows[0]?.waiting) return true;
        await sleep(10);
      }
      return false;
    }

    async function committedRows(sql: string, values: unknown[]) {
      return (await setup.query(sql, values)).rowCount;
    }

    /** Runs one schedule; returns both outcomes and the orphans left. */
    async function run(schedule: Schedule, order: Order, level: Level) {
      const ids = await seed();
      const [write, writeValues] = schedule.write(ids);
      const [remove, removeValues] = schedule.remove(ids);
      let gate = false;
      let writerOutcome: string;
      let deleterOutcome: string;
      try {
        await deleter.query(`BEGIN ISOLATION LEVEL ${level}`);
        if (order === "writer commits after the deleter's snapshot") {
          // The deleter's snapshot: its first statement.
          await deleter.query(
            `SELECT count(*) FROM ${shared("taskEvent")} WHERE id = $1`,
            [ids.event],
          );
          writerOutcome = await outcome(writer.query(write, writeValues));
          // The gate: the write is committed and visible outside both.
          gate =
            writerOutcome === "ok" &&
            (await committedRows(
              `SELECT 1 FROM ${schedule === OLD_COLUMN ? shared("taskEvent") : mainnet("task_event_charge")}
             WHERE ${schedule === OLD_COLUMN ? `id = $1 AND "transactionId" = $2` : `"taskEventId" = $1 AND "transactionId" = $2`}`,
              [ids.event, ids.debit],
            )) === 1;
          deleterOutcome = await outcome(
            deleter
              .query(remove, removeValues)
              .then(() => deleter.query("COMMIT")),
          );
        } else if (order === "writer in flight") {
          await writer.query("BEGIN");
          await writer.query(write, writeValues);
          const deleting = outcome(deleter.query(remove, removeValues));
          gate = await waitsForALock(deleter);
          writerOutcome = await outcome(writer.query("COMMIT"));
          deleterOutcome = await deleting;
          if (deleterOutcome === "ok")
            deleterOutcome = await outcome(deleter.query("COMMIT"));
        } else {
          await deleter.query(remove, removeValues);
          const writing = outcome(writer.query(write, writeValues));
          gate = await waitsForALock(writer);
          deleterOutcome = await outcome(deleter.query("COMMIT"));
          writerOutcome = await writing;
        }
      } finally {
        await deleter.query("ROLLBACK").catch(() => undefined);
        await writer.query("ROLLBACK").catch(() => undefined);
      }
      const {
        rows: [{ n: orphans }],
      } = await setup.query<{ n: number }>(schedule.orphans, [ids.event]);
      const {
        rows: [{ n: charges }],
      } = await setup.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM (
           SELECT "taskEventId" FROM ${mainnet("task_event_charge")}
           ${onSplitLayout ? `UNION ALL SELECT "taskEventId" FROM ${preprod("task_event_charge")}` : ""}
         ) AS links WHERE "taskEventId" = $1`,
        [ids.event],
      );
      await cleanUp(ids);
      return {
        gate,
        writer: writerOutcome,
        deleter: deleterOutcome,
        orphans,
        charges,
      };
    }

    // Every run: the gate was reached, and no row names a parent that is gone.
    // The two outcomes are PostgreSQL's: the key waits for the other side, and
    // a snapshot older than the other side's commit fails to serialize.
    const expected: Record<
      Order,
      Record<Level, [writer: string, deleter: string]>
    > = {
      "writer commits after the deleter's snapshot": {
        "READ COMMITTED": ["ok", "ok"],
        "REPEATABLE READ": ["ok", "40001"],
        SERIALIZABLE: ["ok", "40001"],
      },
      "writer in flight": {
        "READ COMMITTED": ["ok", "ok"],
        "REPEATABLE READ": ["ok", "40001"],
        SERIALIZABLE: ["ok", "40001"],
      },
      "deleter first": {
        "READ COMMITTED": ["23503", "ok"],
        "REPEATABLE READ": ["23503", "ok"],
        SERIALIZABLE: ["23503", "ok"],
      },
    };
    const cases = ORDERS.flatMap((order) =>
      LEVELS.map((level) => [order, level] as const),
    );

    describe.each(["debit", "event"] as const)(
      "the link's key to its %s",
      (parent) => {
        it.each(cases)(
          "%s, deleter at %s",
          async (order, level) => {
            const result = await run(LINK[parent], order, level);
            expect(result).toEqual({
              gate: true,
              writer: expected[order][level][0],
              deleter: expected[order][level][1],
              orphans: 0,
              // A link survives only where the deleter failed.
              charges: expected[order][level][1] === "ok" ? 0 : 1,
            });
          },
          15_000,
        );
      },
    );

    // The tag change is refused whenever the link is there when its key
    // checks; it succeeds only where the link was refused. Either way at most
    // one charge, under the event's own tag.
    const tagExpected: Record<
      Order,
      Record<Level, [writer: string, tagChange: string]>
    > = {
      "writer commits after the deleter's snapshot": {
        "READ COMMITTED": ["ok", "23503"],
        "REPEATABLE READ": ["ok", "23503"],
        SERIALIZABLE: ["ok", "23503"],
      },
      "writer in flight": {
        "READ COMMITTED": ["ok", "23503"],
        "REPEATABLE READ": ["ok", "23503"],
        SERIALIZABLE: ["ok", "23503"],
      },
      "deleter first": {
        "READ COMMITTED": ["23503", "ok"],
        "REPEATABLE READ": ["23503", "ok"],
        SERIALIZABLE: ["23503", "ok"],
      },
    };

    describe("the link's key to its event, against a change of its tag", () => {
      it.each(cases)(
        "%s, tag change at %s",
        async (order, level) => {
          const result = await run(TAG_CHANGE, order, level);
          expect(result).toEqual({
            gate: true,
            writer: tagExpected[order][level][0],
            deleter: tagExpected[order][level][1],
            orphans: 0,
            charges: tagExpected[order][level][0] === "ok" ? 1 : 0,
          });
        },
        15_000,
      );
    });

    describe.runIf(!onSplitLayout)(
      "the old column's key, for comparison",
      () => {
        it.each(cases)(
          "%s, deleter at %s",
          async (order, level) => {
            const result = await run(OLD_COLUMN, order, level);
            expect(result).toEqual({
              gate: true,
              writer: expected[order][level][0],
              deleter: expected[order][level][1],
              orphans: 0,
              charges: 0,
            });
          },
          15_000,
        );
      },
    );
  },
);
