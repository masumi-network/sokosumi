/**
 * A Task's History amount is the sum of the debits its events are linked to
 * in Mainnet's `task_event_charge`, after every write that can move it, on a
 * real PostgreSQL, on both layouts (ticket 54, slice 4).
 *
 * - Completeness: the catalog lists every trigger and every key action on the
 *   Task event table, the Transaction table and the link table (each
 *   Network's copy on the split layout). Each has a case here that performs
 *   that write on a Task with two charges and reads four values: the sum by
 *   the events' column, the sum by the links, the stored amount, and the
 *   amount due. A trigger or key without a case fails the file.
 * - A Preprod write refreshes no Task: its case first sets the stored amount
 *   to a value no refresh computes, and finds it there afterwards.
 * - Beside a charge of the same Task that is still open on another
 *   connection, a debit's delete and a debit's amount change store the amount
 *   that holds both.
 * - The same steps through Core's `/v1` with a real Coworker key.
 *
 * Before the first case the database holds, on a Task of their own: a charged
 * event tagged `preprod` (on the split layout its debit id is on both
 * Networks), which counts nothing, and 200 linked charges.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/helpers/__tests__/history-task-amount-link.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import type { Client, Pool, PoolClient } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  await useHistoricalTaskEventDatabase();
});

// Before any import reads the environment: Preprod is on in the split run
// only, on a deployment whose `NETWORK` is Mainnet, as the unified one.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
  vi.stubEnv("NETWORK", "Mainnet");
});

const outside = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  /** Whether a statement is a link insert: set once the helper is loaded. */
  isLink: (_sql: string): boolean => false,
  /** The next link insert is followed by a statement PostgreSQL fails. */
  failAfterLink: false,
}));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    waitUntil: (promise: Promise<unknown>) => {
      outside.background.push(promise);
    },
    attachDatabasePool: (pool: Pool) => {
      pool.on("connect", (client: PoolClient) => {
        const run = client.query.bind(client) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        (client as { query: unknown }).query = async (...args: unknown[]) => {
          const [first] = args;
          const text =
            typeof first === "string"
              ? first
              : ((first as { text?: string } | undefined)?.text ?? "");
          const result = await run(...args);
          if (outside.failAfterLink && outside.isLink(text)) {
            outside.failAfterLink = false;
            // PostgreSQL fails it: 22012, and the transaction is aborted.
            await run("SELECT 1 / 0");
          }
          return result;
        };
      });
      actual.attachDatabasePool(pool);
    },
  };
});
vi.mock("@/helpers/billing-notification-email", () => ({
  sendBillingNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-publish-queue")
  >()),
  scheduleNotificationPublish: vi.fn(),
}));
vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  dispatchNotificationEmail: vi.fn(async () => undefined),
}));
vi.mock("@/lib/ably/publish", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ably/publish")>()),
  publishTaskEventData: vi.fn(),
}));
vi.mock("@/helpers/calendar-invalidation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/calendar-invalidation")>()),
  deliverCalendarInvalidationsNow: vi.fn(),
}));
vi.mock("@/helpers/task-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/task-notifications")>()),
  notifyTaskParticipantsAdded: vi.fn(),
  notifyTaskStatusEvent: vi.fn(),
}));

import { chargeLinkNetwork } from "@/test/charge-link";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import { createCoreApp } from "@/test-fixtures/core-session";
import {
  client,
  coworkerOf,
  credits,
  made,
  owner,
  removeMade,
  send,
  task,
  waiterOn,
} from "@/test-fixtures/preprod-task-payment";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
/** An amount no refresh computes. */
const MARKED = 777;

const names = testSchemaNames();
const SCHEMAS = {
  shared: names.DATABASE_SCHEMA_SHARED,
  mainnet: names.DATABASE_SCHEMA_MAINNET,
  preprod: names.DATABASE_SCHEMA_PREPROD,
};
type Side = keyof typeof SCHEMAS;
const NETWORKS: readonly ("mainnet" | "preprod")[] = onSplitLayout
  ? ["mainnet", "preprod"]
  : ["mainnet"];
/** A table as SQL names it in this run. */
const sql = (side: Side, table: string) => `"${SCHEMAS[side]}"."${table}"`;
/** A table as the case list names it: with its schema on the split layout only. */
const label = (schema: string, table: string) =>
  onSplitLayout ? `${schema}.${table}` : table;
const EVENT = label(SCHEMAS.shared, "taskEvent");
const DEBIT = (network: Side) => label(SCHEMAS[network], "Transaction");
const LINK = (network: Side) => label(SCHEMAS[network], "task_event_charge");

/** The rows of one case: a Task with two Mainnet charges, 3 and 4. */
function ids() {
  const id = () => randomUUID();
  return {
    payer: id(),
    author: id(),
    owner: id(),
    preprodPayer: id(),
    organization: id(),
    preprodOrganization: id(),
    workspace: id(),
    vendor: id(),
    coworker: id(),
    bot: id(),
    task: id(),
    /** A charge's event has its debit's id. */
    first: id(),
    second: id(),
    /** Split layout: a Preprod charge of the same Task. */
    preprod: id(),
  };
}
type World = ReturnType<typeof ids>;

async function person(db: Client, id: string) {
  await db.query(
    `INSERT INTO ${sql("shared", "user")} (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'History amount', $1 || '@example.test', true, now(), now())`,
    [id],
  );
}

/** A debit on a Network, of its payer and Organization. */
async function debit(
  db: Client,
  network: Side,
  id: string,
  cents: number,
  world: World,
) {
  const preprod = network === "preprod";
  await db.query(
    `INSERT INTO ${sql(network, "Transaction")} (id, "updatedAt", amount, "userId", "organizationId")
     VALUES ($1, now(), $2, $3, $4)`,
    [
      id,
      -cents,
      preprod ? world.preprodPayer : world.payer,
      preprod ? world.preprodOrganization : world.organization,
    ],
  );
}

/** A Task event with its debit in its column and its tag, and no link. */
async function chargedEvent(
  db: Client,
  world: World,
  id: string,
  tag: "mainnet" | "preprod" | null,
) {
  await db.query(
    `INSERT INTO ${sql("shared", "taskEvent")}
       (id, "updatedAt", "taskId", "transactionId", network, "userId", "coworkerId", "sokoBotId")
     VALUES ($1, now(), $2, $1, $3, $4, $5, $6)`,
    [id, world.task, tag, world.author, world.coworker, world.bot],
  );
}

async function link(db: Client, network: Side, id: string) {
  await db.query(
    `INSERT INTO ${sql(network, "task_event_charge")} ("taskEventId", network, "transactionId")
     VALUES ($1, $2, $1)`,
    [id, network],
  );
}

/** A charge as the dual-writing Core release wrote it: the debit, its event, the link. */
async function charge(
  db: Client,
  world: World,
  network: "mainnet" | "preprod",
  id: string,
  cents: number,
) {
  await debit(db, network, id, cents, world);
  await chargedEvent(db, world, id, network);
  await link(db, network, id);
}

async function build(db: Client): Promise<World> {
  const world = ids();
  for (const id of [
    world.payer,
    world.author,
    world.owner,
    world.preprodPayer,
  ]) {
    await person(db, id);
  }
  for (const id of [world.organization, world.preprodOrganization]) {
    await db.query(
      `INSERT INTO ${sql("shared", "organization")} (id, name, slug) VALUES ($1, 'History amount', $1)`,
      [id],
    );
  }
  await db.query(
    `INSERT INTO ${sql("shared", "workspace")} (id, "updatedAt", "userId") VALUES ($1, now(), $2)`,
    [world.workspace, world.owner],
  );
  await db.query(
    `INSERT INTO ${sql("shared", "vendor")} (id, "updatedAt", name, slug) VALUES ($1, now(), 'History amount', $2)`,
    [world.vendor, world.vendor],
  );
  await db.query(
    `INSERT INTO ${sql("shared", "coworker")} (id, "updatedAt", slug, name, "vendorId")
     VALUES ($1, now(), $1, 'History amount', $2)`,
    [world.coworker, world.vendor],
  );
  await db.query(
    `INSERT INTO ${sql("shared", "soko_bot")} (id, "updatedAt", "workspaceId") VALUES ($1, now(), $2)`,
    [world.bot, world.workspace],
  );
  await db.query(
    `INSERT INTO ${sql("shared", "task")} (id, "updatedAt", name, "workspaceId") VALUES ($1, now(), 'History amount', $2)`,
    [world.task, world.workspace],
  );
  await charge(db, world, "mainnet", world.first, 3);
  await charge(db, world, "mainnet", world.second, 4);
  if (onSplitLayout) {
    // Preprod holds a debit under each Mainnet id, and Mainnet one under the
    // Preprod charge's id, each with another amount.
    await debit(db, "preprod", world.first, 999, world);
    await debit(db, "preprod", world.second, 999, world);
    await debit(db, "mainnet", world.preprod, 4000, world);
    await charge(db, world, "preprod", world.preprod, 50);
  }
  return world;
}

async function unbuild(db: Client, world: World) {
  await db.query(`DELETE FROM ${sql("shared", "task")} WHERE id = $1`, [
    world.task,
  ]);
  for (const network of NETWORKS) {
    await db.query(
      `DELETE FROM ${sql(network, "Transaction")} WHERE "userId" = ANY($1::text[])`,
      [[world.payer, world.preprodPayer]],
    );
  }
  await db.query(`DELETE FROM ${sql("shared", "soko_bot")} WHERE id = $1`, [
    world.bot,
  ]);
  await db.query(`DELETE FROM ${sql("shared", "coworker")} WHERE id = $1`, [
    world.coworker,
  ]);
  await db.query(`DELETE FROM ${sql("shared", "vendor")} WHERE id = $1`, [
    world.vendor,
  ]);
  await db.query(`DELETE FROM ${sql("shared", "workspace")} WHERE id = $1`, [
    world.workspace,
  ]);
  await db.query(
    `DELETE FROM ${sql("shared", "organization")} WHERE id = ANY($1::text[])`,
    [[world.organization, world.preprodOrganization]],
  );
  await db.query(
    `DELETE FROM ${sql("shared", "user")} WHERE id = ANY($1::text[])`,
    [[world.payer, world.author, world.owner, world.preprodPayer]],
  );
}

/**
 * A Task's Mainnet amount three ways: by its events' column as `origin/main`
 * summed it, by Mainnet's links, and as History stores it (null: no row).
 */
async function amounts(db: Client, taskId: string) {
  const {
    rows: [row],
  } = await db.query<{
    column: string;
    link: string;
    stored: string | null;
  }>(
    `SELECT
       (SELECT COALESCE(SUM(-t.amount), 0)::text FROM ${sql("shared", "taskEvent")} e
          JOIN ${sql("mainnet", "Transaction")} t ON t.id = e."transactionId"
         WHERE e."taskId" = $1 AND t.amount < 0${
           onSplitLayout ? ` AND e.network IS DISTINCT FROM 'preprod'` : ""
         }) AS "column",
       (SELECT COALESCE(SUM(-t.amount), 0)::text FROM ${sql("shared", "taskEvent")} e
          JOIN ${sql("mainnet", "task_event_charge")} c ON c."taskEventId" = e.id
          JOIN ${sql("mainnet", "Transaction")} t ON t.id = c."transactionId"
         WHERE e."taskId" = $1 AND t.amount < 0) AS "link",
       (SELECT amount::text FROM ${sql("shared", "history")}
         WHERE kind = 'TASK' AND "entityId" = $1) AS "stored"`,
    [taskId],
  );
  return row;
}

const every = (amount: number | bigint) => ({
  column: String(amount),
  link: String(amount),
  stored: String(amount),
});

interface Case {
  /** Rows the write needs; they may refresh the Task. */
  prepare?: (db: Client, world: World) => Promise<unknown>;
  run: (db: Client, world: World) => Promise<unknown>;
  /** The Task's amount afterwards, or `gone`: no History row. */
  amount: number | "gone";
  /** The write must not refresh the Task: the stored amount stays as marked. */
  marked?: true;
  /** The Task's id afterwards, when the write changes it. */
  task?: (world: World) => string;
  /** A second Task the write moves an amount to. */
  other?: { task: (world: World) => string; amount: number };
}

const remove = (side: Side, table: string, id: keyof World) => ({
  run: (db: Client, world: World) =>
    db.query(`DELETE FROM ${sql(side, table)} WHERE id = $1`, [world[id]]),
});
/** The row's id changes; its new id is the old one with `-renamed`, or a new UUID. */
const rename = (
  side: Side,
  table: string,
  id: keyof World,
  to: "text" | "uuid" = "text",
) => ({
  run: (db: Client, world: World) =>
    db.query(
      `UPDATE ${sql(side, table)} SET id = ${
        to === "uuid" ? "$2::uuid" : `id || '-renamed'`
      } WHERE id = $1`,
      to === "uuid" ? [world[id], RENAMED] : [world[id]],
    ),
});
const RENAMED = "00000000-0000-7000-8000-0000000054aa";
/** The split test layout has no key from an event to its debit: the test follows a debit's new id itself. */
const renameDebit = (network: "mainnet" | "preprod", id: keyof World) => ({
  run: async (db: Client, world: World) => {
    await rename(network, "Transaction", id).run(db, world);
    if (onSplitLayout) {
      await db.query(
        `UPDATE ${sql("shared", "taskEvent")} SET "transactionId" = "transactionId" || '-renamed'
         WHERE id = $1`,
        [world[id]],
      );
    }
  },
});

/** One case per trigger and per key action of the three tables. */
function cases(): Record<string, Case> {
  const mainnet: Record<string, Case> = {
    [`${EVENT} INSERT history_task_event_sync`]: {
      run: (db, world) =>
        db.query(
          `INSERT INTO ${sql("shared", "taskEvent")} (id, "updatedAt", "taskId", comment)
           VALUES ($1, now(), $2, 'no charge')`,
          [randomUUID(), world.task],
        ),
      amount: 7,
    },
    [`${EVENT} UPDATE history_task_event_sync`]: {
      run: (db, world) =>
        db.query(
          `UPDATE ${sql("shared", "taskEvent")} SET comment = 'edited' WHERE id = $1`,
          [world.first],
        ),
      amount: 7,
    },
    [`${EVENT} DELETE history_task_event_sync`]: {
      ...remove("shared", "taskEvent", "second"),
      amount: 3,
    },
    [`${DEBIT("mainnet")} INSERT history_transaction_sync`]: {
      run: (db, world) => debit(db, "mainnet", randomUUID(), 5, world),
      amount: 7,
    },
    [`${DEBIT("mainnet")} UPDATE history_transaction_sync`]: {
      run: (db, world) =>
        db.query(
          `UPDATE ${sql("mainnet", "Transaction")} SET amount = -5 WHERE id = $1`,
          [world.first],
        ),
      amount: 9,
    },
    [`${DEBIT("mainnet")} DELETE history_transaction_sync`]: {
      ...remove("mainnet", "Transaction", "second"),
      amount: 3,
    },
    [`${LINK("mainnet")} INSERT history_task_event_charge_sync`]: {
      run: (db, world) => charge(db, world, "mainnet", randomUUID(), 5),
      amount: 12,
    },
    [`${LINK("mainnet")} UPDATE history_task_event_charge_sync`]: {
      // The first charge moves to an event of another Task, columns and link.
      prepare: async (db, world) => {
        await db.query(
          `INSERT INTO ${sql("shared", "task")} (id, "updatedAt", name, "workspaceId")
           VALUES ($1, now(), 'Receives a charge', $2)`,
          [`${world.task}-other`, world.workspace],
        );
        await db.query(
          `INSERT INTO ${sql("shared", "taskEvent")} (id, "updatedAt", "taskId", network)
           VALUES ($1, now(), $2, 'mainnet')`,
          [`${world.first}-moved`, `${world.task}-other`],
        );
      },
      run: async (db, world) => {
        await db.query(
          `UPDATE ${sql("shared", "taskEvent")} SET "transactionId" = NULL WHERE id = $1`,
          [world.first],
        );
        await db.query(
          `UPDATE ${sql("shared", "taskEvent")} SET "transactionId" = $2 WHERE id = $1`,
          [`${world.first}-moved`, world.first],
        );
        await db.query(
          `UPDATE ${sql("mainnet", "task_event_charge")} SET "taskEventId" = $2
           WHERE "taskEventId" = $1`,
          [world.first, `${world.first}-moved`],
        );
      },
      amount: 4,
      other: { task: (world) => `${world.task}-other`, amount: 3 },
    },
    [`${LINK("mainnet")} DELETE history_task_event_charge_sync`]: {
      // With its event's column, as nothing removes a link alone.
      run: async (db, world) => {
        await db.query(
          `UPDATE ${sql("shared", "taskEvent")} SET "transactionId" = NULL WHERE id = $1`,
          [world.second],
        );
        await db.query(
          `DELETE FROM ${sql("mainnet", "task_event_charge")} WHERE "taskEventId" = $1`,
          [world.second],
        );
      },
      amount: 3,
    },
    [`${DEBIT("mainnet")} Transaction_userId_fkey ON DELETE CASCADE`]: {
      ...remove("shared", "user", "payer"),
      amount: 0,
    },
    [`${DEBIT("mainnet")} Transaction_userId_fkey ON UPDATE CASCADE`]: {
      ...rename("shared", "user", "payer"),
      amount: 7,
    },
    [`${DEBIT("mainnet")} Transaction_organizationId_fkey ON DELETE SET NULL`]:
      { ...remove("shared", "organization", "organization"), amount: 7 },
    [`${DEBIT("mainnet")} Transaction_organizationId_fkey ON UPDATE CASCADE`]: {
      ...rename("shared", "organization", "organization"),
      amount: 7,
    },
    [`${EVENT} taskEvent_coworkerId_fkey ON DELETE SET NULL`]: {
      ...remove("shared", "coworker", "coworker"),
      amount: 7,
    },
    [`${EVENT} taskEvent_coworkerId_fkey ON UPDATE CASCADE`]: {
      ...rename("shared", "coworker", "coworker"),
      amount: 7,
    },
    [`${EVENT} taskEvent_sokoBotId_fkey ON DELETE SET NULL`]: {
      ...remove("shared", "soko_bot", "bot"),
      amount: 7,
    },
    [`${EVENT} taskEvent_sokoBotId_fkey ON UPDATE CASCADE`]: {
      ...rename("shared", "soko_bot", "bot", "uuid"),
      amount: 7,
    },
    [`${EVENT} taskEvent_userId_fkey ON DELETE SET NULL`]: {
      ...remove("shared", "user", "author"),
      amount: 7,
    },
    [`${EVENT} taskEvent_userId_fkey ON UPDATE CASCADE`]: {
      ...rename("shared", "user", "author"),
      amount: 7,
    },
    [`${EVENT} taskEvent_taskId_fkey ON DELETE CASCADE`]: {
      ...remove("shared", "task", "task"),
      amount: "gone",
    },
    [`${EVENT} taskEvent_taskId_fkey ON UPDATE CASCADE`]: {
      ...rename("shared", "task", "task"),
      amount: 7,
      task: (world) => `${world.task}-renamed`,
    },
    [`${LINK("mainnet")} task_event_charge_taskEventId_network_fkey ON DELETE CASCADE`]:
      { ...remove("shared", "taskEvent", "second"), amount: 3 },
    [`${LINK("mainnet")} task_event_charge_transactionId_fkey ON DELETE CASCADE`]:
      { ...remove("mainnet", "Transaction", "second"), amount: 3 },
    [`${LINK("mainnet")} task_event_charge_transactionId_fkey ON UPDATE CASCADE`]:
      { ...renameDebit("mainnet", "first"), amount: 7 },
  };
  if (!onSplitLayout) {
    return {
      ...mainnet,
      // The key the split test layout drops.
      [`${EVENT} taskEvent_transactionId_fkey ON DELETE SET NULL`]: {
        ...remove("mainnet", "Transaction", "second"),
        amount: 3,
      },
      [`${EVENT} taskEvent_transactionId_fkey ON UPDATE CASCADE`]: {
        ...rename("mainnet", "Transaction", "first"),
        amount: 7,
      },
    };
  }
  // Preprod's copies refresh no Task: the stored amount stays as marked.
  const quiet = { amount: 7, marked: true } as const;
  return {
    ...mainnet,
    [`${DEBIT("preprod")} INSERT history_transaction_sync`]: {
      run: (db, world) => debit(db, "preprod", randomUUID(), 5, world),
      ...quiet,
    },
    [`${DEBIT("preprod")} UPDATE history_transaction_sync`]: {
      // The Preprod charge's debit, and the one under a Mainnet charge's id.
      run: (db, world) =>
        db.query(
          `UPDATE ${sql("preprod", "Transaction")} SET amount = -60 WHERE id = ANY($1::text[])`,
          [[world.preprod, world.first]],
        ),
      ...quiet,
    },
    [`${DEBIT("preprod")} DELETE history_transaction_sync`]: {
      ...remove("preprod", "Transaction", "first"),
      ...quiet,
    },
    [`${LINK("preprod")} INSERT history_task_event_charge_sync`]: {
      prepare: async (db, world) => {
        const id = `${world.preprod}-second`;
        await debit(db, "preprod", id, 60, world);
        await chargedEvent(db, world, id, "preprod");
      },
      run: (db, world) => link(db, "preprod", `${world.preprod}-second`),
      ...quiet,
    },
    [`${LINK("preprod")} UPDATE history_task_event_charge_sync`]: {
      // Onto itself: the old row's lookup and the new row's are both the marked Task's.
      run: (db, world) =>
        db.query(
          `UPDATE ${sql("preprod", "task_event_charge")} SET "transactionId" = "transactionId"
           WHERE "taskEventId" = $1`,
          [world.preprod],
        ),
      ...quiet,
    },
    [`${LINK("preprod")} DELETE history_task_event_charge_sync`]: {
      run: (db, world) =>
        db.query(
          `DELETE FROM ${sql("preprod", "task_event_charge")} WHERE "taskEventId" = $1`,
          [world.preprod],
        ),
      ...quiet,
    },
    [`${DEBIT("preprod")} Transaction_userId_fkey ON DELETE CASCADE`]: {
      ...remove("shared", "user", "preprodPayer"),
      ...quiet,
    },
    [`${DEBIT("preprod")} Transaction_userId_fkey ON UPDATE CASCADE`]: {
      ...rename("shared", "user", "preprodPayer"),
      ...quiet,
    },
    [`${DEBIT("preprod")} Transaction_organizationId_fkey ON DELETE SET NULL`]:
      { ...remove("shared", "organization", "preprodOrganization"), ...quiet },
    [`${DEBIT("preprod")} Transaction_organizationId_fkey ON UPDATE CASCADE`]: {
      ...rename("shared", "organization", "preprodOrganization"),
      ...quiet,
    },
    // The event's own delete refreshes its Task; Preprod's link goes with it.
    [`${LINK("preprod")} task_event_charge_taskEventId_network_fkey ON DELETE CASCADE`]:
      { ...remove("shared", "taskEvent", "preprod"), amount: 7 },
    [`${LINK("preprod")} task_event_charge_transactionId_fkey ON DELETE CASCADE`]:
      { ...remove("preprod", "Transaction", "preprod"), ...quiet },
    [`${LINK("preprod")} task_event_charge_transactionId_fkey ON UPDATE CASCADE`]:
      { ...rename("preprod", "Transaction", "preprod"), ...quiet },
  };
}

/** What the catalog lists for the three tables, named as the cases are. */
async function catalogued(db: Client) {
  const { rows } = await db.query<{
    schema: string;
    table: string;
    name: string;
    fires: string;
  }>(
    `SELECT n.nspname AS schema, c.relname AS "table", t.tgname AS name, op.name AS fires
     FROM pg_trigger t
     JOIN pg_class c ON c.oid = t.tgrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN (VALUES ('INSERT', 4), ('DELETE', 8), ('UPDATE', 16), ('TRUNCATE', 32)) AS op(name, bit)
       ON t.tgtype & op.bit <> 0
     WHERE NOT t.tgisinternal AND n.nspname = ANY($1) AND c.relname = ANY($2)
     UNION ALL
     SELECT n.nspname, c.relname, k.conname, 'ON ' || fired.event || ' ' || does.name
     FROM pg_constraint k
     JOIN pg_class c ON c.oid = k.conrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL (VALUES ('DELETE', k.confdeltype::text), ('UPDATE', k.confupdtype::text))
       AS fired(event, action)
     JOIN (VALUES ('c', 'CASCADE'), ('n', 'SET NULL'), ('d', 'SET DEFAULT')) AS does(action, name)
       ON does.action = fired.action
     WHERE k.contype = 'f' AND n.nspname = ANY($1) AND c.relname = ANY($2)`,
    [
      [...new Set(Object.values(SCHEMAS))],
      ["taskEvent", "Transaction", "task_event_charge"],
    ],
  );
  return rows.map(({ schema, table, name, fires }) =>
    fires.startsWith("ON ")
      ? `${label(schema, table)} ${name} ${fires}`
      : `${label(schema, table)} ${fires} ${name}`,
  );
}

/** Runs on a connection of its own in a transaction that is rolled back. */
async function rolledBack<T>(run: (db: Client) => Promise<T>): Promise<T> {
  const db = await client();
  try {
    await db.query("BEGIN");
    try {
      return await run(db);
    } finally {
      await db.query("ROLLBACK");
    }
  } finally {
    await db.end();
  }
}

const record = made();
/** The Task of the rows seeded before the first case. */
const seeded = { task: "", many: "", world: undefined as World | undefined };

describe.runIf(enabled)("a Task's History amount through the link", () => {
  beforeAll(async () => {
    outside.isLink = (text) => chargeLinkNetwork(text) !== undefined;
    const db = await client();
    try {
      const world = await build(db);
      seeded.world = world;
      // A charged event tagged `preprod`: its debit id is Mainnet's too.
      const tagged = `${world.task}-tagged`;
      await debit(db, "mainnet", tagged, 9, world);
      await chargedEvent(db, world, tagged, "preprod");
      seeded.task = world.task;
      // The refresh cost: a Task with 200 linked charges, each 2.
      seeded.many = `${world.task}-many`;
      await db.query(
        `INSERT INTO ${sql("shared", "task")} (id, "updatedAt", name, "workspaceId")
         VALUES ($1, now(), 'Many charges', $2)`,
        [seeded.many, world.workspace],
      );
      await db.query(
        `INSERT INTO ${sql("mainnet", "Transaction")} (id, "updatedAt", amount, "userId")
         SELECT $1 || '-' || n, now(), -2, $2 FROM generate_series(1, 200) AS n`,
        [seeded.many, world.payer],
      );
      await db.query(
        `INSERT INTO ${sql("shared", "taskEvent")} (id, "updatedAt", "taskId", "transactionId", network)
         SELECT $1 || '-' || n, now(), $1, $1 || '-' || n, 'mainnet' FROM generate_series(1, 200) AS n`,
        [seeded.many],
      );
      await db.query(
        `INSERT INTO ${sql("mainnet", "task_event_charge")} ("taskEventId", network, "transactionId")
         SELECT $1 || '-' || n, 'mainnet', $1 || '-' || n FROM generate_series(1, 200) AS n`,
        [seeded.many],
      );
    } finally {
      await db.end();
    }
  }, SETUP_TIMEOUT);

  beforeEach(() => {
    outside.failAfterLink = false;
  });

  afterAll(async () => {
    const db = await client();
    try {
      if (seeded.world) {
        await db.query(`DELETE FROM ${sql("shared", "task")} WHERE id = $1`, [
          seeded.many,
        ]);
        await unbuild(db, seeded.world);
      }
    } finally {
      await db.end();
    }
    await removeMade(record);
  }, SETUP_TIMEOUT);

  it("has a case for every trigger and key action the catalog lists on the three tables", async () => {
    const listed = await rolledBack(catalogued);
    expect(Object.keys(cases()).sort()).toEqual(listed.sort());
  });

  it.each(Object.keys(cases()))(
    "stores the amount of Mainnet's links after: %s",
    async (name) => {
      const {
        prepare,
        run,
        amount,
        marked,
        task: renamed,
        other,
      } = cases()[name];
      const found = await rolledBack(async (db) => {
        const world = await build(db);
        const before = await amounts(db, world.task);
        await prepare?.(db, world);
        if (marked) {
          await db.query(
            `UPDATE ${sql("shared", "history")} SET amount = ${MARKED}
             WHERE kind = 'TASK' AND "entityId" = $1`,
            [world.task],
          );
        }
        await run(db, world);
        return {
          before,
          after: await amounts(db, renamed ? renamed(world) : world.task),
          other: other && (await amounts(db, other.task(world))),
        };
      });

      expect(found.before).toEqual(every(7));
      expect(found.after).toEqual(
        amount === "gone"
          ? { column: "0", link: "0", stored: null }
          : { ...every(amount), stored: String(marked ? MARKED : amount) },
      );
      expect(found.other).toEqual(other && every(other.amount));
    },
    CASE_TIMEOUT,
  );

  // A TRUNCATE fires no row trigger: the reset of Preprod refreshes no Task.
  it.runIf(onSplitLayout)(
    "leaves a Task's stored amount as it is when Preprod's links are emptied with TRUNCATE",
    async () => {
      const found = await rolledBack(async (db) => {
        const world = await build(db);
        await db.query(
          `UPDATE ${sql("shared", "history")} SET amount = ${MARKED}
           WHERE kind = 'TASK' AND "entityId" = $1`,
          [world.task],
        );
        await db.query(`TRUNCATE ${sql("preprod", "task_event_charge")}`);
        return amounts(db, world.task);
      });
      expect(found).toEqual({ ...every(7), stored: String(MARKED) });
    },
    CASE_TIMEOUT,
  );

  it("counts a linked debit only while it is a spend", async () => {
    const found = await rolledBack(async (db) => {
      const world = await build(db);
      await db.query(
        `UPDATE ${sql("mainnet", "Transaction")} SET amount = 3 WHERE id = $1`,
        [world.first],
      );
      return amounts(db, world.task);
    });
    expect(found).toEqual(every(4));
  });

  // The state every charge is in once Core stops writing the column (slice 6).
  it("refreshes a Task through the link alone when its event's column is empty", async () => {
    const found = await rolledBack(async (db) => {
      const world = await build(db);
      await db.query(
        `UPDATE ${sql("shared", "taskEvent")} SET "transactionId" = NULL WHERE id = $1`,
        [world.first],
      );
      const emptied = await amounts(db, world.task);
      await db.query(
        `UPDATE ${sql("mainnet", "Transaction")} SET amount = -5 WHERE id = $1`,
        [world.first],
      );
      return { emptied, changed: await amounts(db, world.task) };
    });
    expect(found).toEqual({
      emptied: { column: "4", link: "7", stored: "7" },
      changed: { column: "4", link: "9", stored: "9" },
    });
  });

  it("counts nothing for a charged event tagged preprod, and every one of 200 linked charges", async () => {
    const db = await client();
    try {
      // The tagged event's debit is a Mainnet spend of 9: the column's sum on
      // today's layout counts it, as `origin/main`'s History did there.
      expect(await amounts(db, seeded.task)).toEqual({
        ...every(7),
        column: onSplitLayout ? "7" : "16",
      });
      expect(await amounts(db, seeded.many)).toEqual(every(400));
    } finally {
      await db.end();
    }
  });

  describe("beside a charge of the same Task that is still open", () => {
    /**
     * A charge of 5 is open on its own connection; `write` runs on another
     * and waits for it; the charge commits. The amounts afterwards.
     */
    async function besideAnOpenCharge(
      write: (db: Client, world: World) => Promise<unknown>,
    ) {
      const [open, other, watch] = [
        await client(),
        await client(),
        await client(),
      ];
      let world: World | undefined;
      try {
        world = await build(watch);
        const {
          rows: [{ pid }],
        } = await open.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        // As Core's charge: one Serializable transaction.
        await open.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        await charge(open, world, "mainnet", randomUUID(), 5);
        const writing = write(other, world);
        await waiterOn(watch, pid);
        await open.query("COMMIT");
        await writing;
        return await amounts(watch, world.task);
      } finally {
        await open.query("ROLLBACK").catch(() => undefined);
        if (world) await unbuild(watch, world);
        await Promise.all([open.end(), other.end(), watch.end()]);
      }
    }

    it(
      "stores both when another debit of the Task is deleted",
      async () => {
        expect(
          await besideAnOpenCharge((db, world) =>
            db.query(
              `DELETE FROM ${sql("mainnet", "Transaction")} WHERE id = $1`,
              [world.second],
            ),
          ),
        ).toEqual(every(8));
      },
      CASE_TIMEOUT,
    );

    it(
      "stores both when another debit's amount changes",
      async () => {
        expect(
          await besideAnOpenCharge((db, world) =>
            db.query(
              `UPDATE ${sql("mainnet", "Transaction")} SET amount = -6 WHERE id = $1`,
              [world.first],
            ),
          ),
        ).toEqual(every(15));
      },
      CASE_TIMEOUT,
    );
  });

  it(
    "keeps the stored amount equal to the linked debits at every step through Core's route",
    async () => {
      const app = createCoreApp();
      const coworker = await coworkerOf(record);
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const linkOnly = (amount: bigint) => ({ ...every(amount), column: "0" });
      const post = async (body: unknown) => {
        const answer = await send(app, coworker.token, taskId, body);
        while (outside.background.length > 0) {
          await Promise.allSettled(outside.background.splice(0));
        }
        return answer;
      };
      const db = await client();
      try {
        const first = await post({ credits: 3 });
        expect(first.status).toBe(201);
        expect(await amounts(db, taskId)).toEqual(linkOnly(credits(3)));

        const second = await post({ credits: 4 });
        expect(second.status).toBe(201);
        expect(await amounts(db, taskId)).toEqual(linkOnly(credits(7)));

        // The second debit's amount changes.
        await db.query(
          `UPDATE ${sql("mainnet", "Transaction")} SET amount = $2 WHERE id = $1`,
          [second.body.data?.transactionId, String(-credits(6))],
        );
        expect(await amounts(db, taskId)).toEqual(linkOnly(credits(9)));

        // The first debit is deleted: its consumptions first, as a deletion does.
        const gone = first.body.data?.transactionId;
        await db.query(
          `DELETE FROM ${sql("mainnet", "credit_consumption")} WHERE "transactionId" = $1`,
          [gone],
        );
        await db.query(
          `DELETE FROM ${sql("mainnet", "Transaction")} WHERE id = $1`,
          [gone],
        );
        // A dual-written event's column was emptied by its key, which the split
        // test layout does not have: there the older Core deletion emptied it
        // itself. Both events written by this route already had NULL columns.
        expect(await amounts(db, taskId)).toEqual(linkOnly(credits(6)));

        // A charge that rolls back.
        outside.failAfterLink = true;
        expect((await post({ credits: 5 })).status).toBe(500);
        expect(outside.failAfterLink).toBe(false);
        expect(await amounts(db, taskId)).toEqual(linkOnly(credits(6)));

        // The second event is deleted.
        await db.query(
          `DELETE FROM ${sql("shared", "taskEvent")} WHERE id = $1`,
          [second.body.data?.id],
        );
        expect(await amounts(db, taskId)).toEqual(every(0));

        // The Task is deleted: its History row goes with it.
        await db.query(`DELETE FROM ${sql("shared", "task")} WHERE id = $1`, [
          taskId,
        ]);
        expect(await amounts(db, taskId)).toEqual({
          column: "0",
          link: "0",
          stored: null,
        });
      } finally {
        await db.end();
      }
    },
    CASE_TIMEOUT,
  );
});
