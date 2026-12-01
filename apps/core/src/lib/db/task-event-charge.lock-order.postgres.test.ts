/**
 * The order in which a debit's delete reaches its child rows, with the charge
 * link among them, on two real connections of a real PostgreSQL (ticket 54,
 * slice 2).
 *
 * A debit's delete runs one action per key into `Transaction`, in the keys'
 * firing order. That order is this database's own: the byte order of the
 * actions' trigger names, which end in the oid each action got when a
 * migration or a restore created its key. A writer that holds a row lock on
 * one child and then takes one on another meets that order: the delete waits
 * at the first locked child it reaches, and the writer's second lock is free
 * or closes a cycle, which PostgreSQL ends with `40P01` for one of the two:
 * the one whose `deadlock_timeout` runs out first once the cycle is closed.
 *
 * For the pairs (credit consumption, link) and (link, Soko Bot usage), in
 * both orders, three runs each, at READ COMMITTED with `deadlock_timeout` 1 s.
 * Which order closes a cycle is read from this database's catalog: without a
 * cycle both must commit, with one exactly one of the two must end in `40P01`.
 * Beside them, on today's layout, the same schedules with the event's own
 * column in the link's place (its key is not there on the split test layout).
 * `LOCK_ORDER_OUT` keeps the firing order and every run's outcome, with the
 * side PostgreSQL ended.
 *
 * Each run commits its rows and removes them afterwards, so it needs the
 * database to itself (CI's one database per worker) or this file alone.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/lib/db/task-event-charge.lock-order.postgres.test.ts
 */
import { writeFileSync } from "node:fs";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  chargeLinkGate,
  EVERY_CHARGE_LINKED,
  seedChargesWithoutLinks,
} from "@/test/charge-link";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const ON_POSTGRES =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const names = testSchemaNames();
const shared = (name: string) => `"${names.DATABASE_SCHEMA_SHARED}"."${name}"`;
const mainnet = (name: string) =>
  `"${names.DATABASE_SCHEMA_MAINNET}"."${name}"`;

/** A child row of the debit that a writer locks. */
type Child = "consumption" | "link" | "usage" | "event";
/** What stands for the charge: its link, or the event's own column alone. */
type Charge = "link" | "event";

interface Ids {
  user: string;
  workspace: string;
  task: string;
  bot: string;
  grant: string;
  bucket: string;
  debit: string;
  consumption: string;
  event: string;
  usage: string;
}

/** The table of each child row. */
const TABLE: Record<Child, string> = {
  consumption: "credit_consumption",
  link: "task_event_charge",
  usage: "soko_bot_usage",
  event: "taskEvent",
};

const LOCK: Record<Child, (ids: Ids) => [string, unknown[]]> = {
  consumption: (ids) => [
    `SELECT 1 FROM ${mainnet("credit_consumption")} WHERE id = $1 FOR UPDATE`,
    [ids.consumption],
  ],
  link: (ids) => [
    `SELECT 1 FROM ${mainnet("task_event_charge")} WHERE "taskEventId" = $1 FOR UPDATE`,
    [ids.event],
  ],
  usage: (ids) => [
    `SELECT 1 FROM ${mainnet("soko_bot_usage")} WHERE id = $1 FOR UPDATE`,
    [ids.usage],
  ],
  event: (ids) => [
    `SELECT 1 FROM ${shared("taskEvent")} WHERE id = $1 FOR UPDATE`,
    [ids.event],
  ],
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

const recorded: Record<string, unknown> = {};

describe.runIf(ON_POSTGRES)("a debit's delete and its child rows", () => {
  let setup: Client;
  let watch: Client;
  let started: Date;
  let unlinked: Awaited<ReturnType<typeof seedChargesWithoutLinks>>;
  let earlier: Ids;
  /** The child table of each key into Mainnet's Transaction, in the firing order of the delete's actions. */
  let firing: string[];

  const connect = async () => {
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    return db;
  };

  /** A debit with a consumption, a charged event and a Soko Bot usage row. */
  async function seed(charge: Charge): Promise<Ids> {
    const ids: Ids = {
      user: uuidv7(),
      workspace: uuidv7(),
      task: uuidv7(),
      bot: uuidv7(),
      grant: uuidv7(),
      bucket: uuidv7(),
      debit: uuidv7(),
      consumption: uuidv7(),
      event: uuidv7(),
      usage: uuidv7(),
    };
    await setup.query(
      `INSERT INTO ${shared("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Lock order', $1 || '@example.invalid', false, now(), now())`,
      [ids.user],
    );
    await setup.query(
      `INSERT INTO ${shared("workspace")} (id, "updatedAt", "userId") VALUES ($1, now(), $2)`,
      [ids.workspace, ids.user],
    );
    await setup.query(
      `INSERT INTO ${shared("task")} (id, "updatedAt", name, "workspaceId") VALUES ($1, now(), 'Lock order', $2)`,
      [ids.task, ids.workspace],
    );
    await setup.query(
      `INSERT INTO ${shared("soko_bot")} (id, "updatedAt", "userId", "workspaceId") VALUES ($1, now(), $2, $3)`,
      [ids.bot, ids.user, ids.workspace],
    );
    await setup.query(
      `INSERT INTO ${mainnet("Transaction")} (id, amount, "userId", "updatedAt")
       VALUES ($1, 1, $3, now()), ($2, -1, $3, now())`,
      [ids.grant, ids.debit, ids.user],
    );
    await setup.query(
      `INSERT INTO ${mainnet("credit_bucket")} (id, "sourceTransactionId", "userId", amount, "updatedAt")
       VALUES ($1, $2, $3, 1, now())`,
      [ids.bucket, ids.grant, ids.user],
    );
    await setup.query(
      `INSERT INTO ${mainnet("credit_consumption")} (id, amount, "bucketId", "transactionId")
       VALUES ($1, 1, $2, $3)`,
      [ids.consumption, ids.bucket, ids.debit],
    );
    // With its column alone the event is a charge of before the link: a day old.
    await setup.query(
      `INSERT INTO ${shared("taskEvent")} (id, "createdAt", "updatedAt", "taskId", network, "transactionId")
       VALUES ($1, now() - $4::interval, now(), $2, 'mainnet', $3)`,
      [ids.event, ids.task, ids.debit, charge === "link" ? "0" : "1 day"],
    );
    if (charge === "link") {
      await setup.query(
        `INSERT INTO ${mainnet("task_event_charge")} ("taskEventId", network, "transactionId")
         VALUES ($1, 'mainnet', $2)`,
        [ids.event, ids.debit],
      );
    }
    await setup.query(
      `INSERT INTO ${mainnet("soko_bot_usage")} (id, "userId", "sokoBotId", "transactionId", "idempotencyKey", cents, "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 1, now())`,
      [ids.usage, ids.user, ids.bot, ids.debit, ids.usage],
    );
    return ids;
  }

  /** Removes a run's rows, whatever the run left. */
  async function remove(ids: Ids) {
    await setup.query(`DELETE FROM ${shared("task")} WHERE id = $1`, [
      ids.task,
    ]);
    await setup.query(
      `DELETE FROM ${mainnet("soko_bot_usage")} WHERE id = $1`,
      [ids.usage],
    );
    await setup.query(
      `DELETE FROM ${mainnet("credit_consumption")} WHERE id = $1`,
      [ids.consumption],
    );
    await setup.query(`DELETE FROM ${mainnet("credit_bucket")} WHERE id = $1`, [
      ids.bucket,
    ]);
    await setup.query(
      `DELETE FROM ${mainnet("Transaction")} WHERE id = ANY($1::text[])`,
      [[ids.grant, ids.debit]],
    );
    await setup.query(`DELETE FROM ${shared("soko_bot")} WHERE id = $1`, [
      ids.bot,
    ]);
    await setup.query(`DELETE FROM ${shared("user")} WHERE id = $1`, [
      ids.user,
    ]);
  }

  const pid = async (db: Client) =>
    (await db.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]
      ?.pid as number;

  /** Waits until PostgreSQL reports `waiter` blocked by `holder`. */
  async function blocked(waiter: number, holder: number) {
    for (let tries = 0; tries < 400; tries += 1) {
      const { rows } = await watch.query<{ waits: boolean }>(
        "SELECT $2::int = ANY(pg_blocking_pids($1)) AS waits",
        [waiter, holder],
      );
      if (rows[0]?.waits) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("The delete never waited for the writer");
  }

  /**
   * The writer locks `first`; the delete of the debit waits for it; the
   * writer locks `second`. Both end by themselves or by PostgreSQL's choice.
   */
  async function run(charge: Charge, first: Child, second: Child) {
    const ids = await seed(charge);
    const writer = await connect();
    const deleter = await connect();
    try {
      for (const db of [writer, deleter]) {
        await db.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await db.query("SET LOCAL deadlock_timeout = '1s'");
      }
      await writer.query(...LOCK[first](ids));
      // Read before the delete is sent: its connection answers nothing while it waits.
      const pids = { writer: await pid(writer), deleter: await pid(deleter) };
      const deleting = outcome(
        deleter.query(`DELETE FROM ${mainnet("Transaction")} WHERE id = $1`, [
          ids.debit,
        ]),
      );
      await blocked(pids.deleter, pids.writer);
      const locked = await outcome(writer.query(...LOCK[second](ids)));
      await writer.query(locked === "ok" ? "COMMIT" : "ROLLBACK");
      const deleted = await deleting;
      await deleter.query(deleted === "ok" ? "COMMIT" : "ROLLBACK");
      return { writer: locked, deleter: deleted };
    } finally {
      await writer.end();
      await deleter.end();
      await remove(ids);
    }
  }

  /**
   * Whether the writer's second lock closes a cycle. The delete waits at
   * `first` and has by then locked every child whose action fired before it:
   * a `second` among those waits for the delete, a later one is still free.
   */
  const closesCycle = (first: Child, second: Child) =>
    firing.indexOf(TABLE[second]) < firing.indexOf(TABLE[first]);

  /**
   * Three runs of one schedule, each held to this database's firing order:
   * both commit, or one of the two ends in `40P01` when the second lock
   * closes a cycle. Which one PostgreSQL ends is recorded, not required.
   */
  async function thrice(charge: Charge, first: Child, second: Child) {
    const cycle = closesCycle(first, second);
    const runs = [];
    for (let at = 0; at < 3; at += 1)
      runs.push(await run(charge, first, second));
    recorded[
      `${charge === "link" ? "link" : "old column"}: ${first} then ${second}`
    ] = { cycle, runs };
    const expected = cycle ? ["40P01", "ok"] : ["ok", "ok"];
    expect(runs.map(({ writer, deleter }) => [writer, deleter].sort())).toEqual(
      [expected, expected, expected],
    );
  }

  beforeAll(async () => {
    setup = await connect();
    watch = await connect();
    // The delete's actions run in the byte order of their trigger names.
    const { rows } = await setup.query<{ child: string }>(
      `SELECT child.relname AS child
         FROM pg_trigger action
         JOIN pg_constraint key ON key.oid = action.tgconstraint
         JOIN pg_class child ON child.oid = key.conrelid
        WHERE action.tgrelid = $1::regclass AND action.tgisinternal
          AND (action.tgtype & 8) <> 0
        ORDER BY action.tgname COLLATE "C"`,
      [mainnet("Transaction")],
    );
    firing = rows.map((row) => row.child);
    recorded["keys into Mainnet's Transaction, in firing order"] = firing;
    earlier = await seed("event");
    unlinked = await seedChargesWithoutLinks(earlier.task, earlier.user);
    started = new Date();
  }, 60_000);

  afterAll(async () => {
    if (process.env.LOCK_ORDER_OUT) {
      writeFileSync(
        `${process.env.LOCK_ORDER_OUT}/${onSplitLayout ? "split" : "today"}.json`,
        `${JSON.stringify(recorded, null, 2)}\n`,
      );
    }
    await unlinked?.remove();
    if (earlier) await remove(earlier);
    await setup?.end();
    await watch?.end();
  }, 60_000);

  it("finds one key into Mainnet's Transaction for each child a writer locks, so each has one place in the firing order", () => {
    const keys = (child: Child) =>
      firing.filter((table) => table === TABLE[child]).length;
    expect({
      consumption: keys("consumption"),
      link: keys("link"),
      usage: keys("usage"),
      event: keys("event"),
    }).toEqual({
      consumption: 1,
      link: 1,
      usage: 1,
      // The split test layout drops the event's key.
      event: onSplitLayout ? 0 : 1,
    });
  });

  it.each([
    ["consumption", "link"],
    ["link", "consumption"],
    ["usage", "link"],
    ["link", "usage"],
  ] as const)(
    "a writer that locks the %s and then the %s deadlocks with the delete only where this database's firing order closes a cycle, in three runs",
    (first, second) => thrice("link", first, second),
    60_000,
  );

  // The event's own key into Transaction has its own place in the firing
  // order, so a pair can end the other way round than with the link.
  it.skipIf(onSplitLayout).each([
    ["consumption", "event"],
    ["event", "consumption"],
    ["event", "usage"],
    ["usage", "event"],
  ] as const)(
    "with the event's column alone, a writer that locks the %s and then the %s deadlocks with the delete only where this database's firing order closes a cycle, in three runs",
    (first, second) => thrice("event", first, second),
    60_000,
  );

  it("leaves no charge written since the file started without its link", async () => {
    expect(await chargeLinkGate(started)).toEqual(EVERY_CHARGE_LINKED);
  });
});
