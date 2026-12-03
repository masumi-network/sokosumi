/**
 * What the PostgreSQL tests of a Task charge's link share (ticket 54, slice
 * 2): the one statement `linkTaskEventCharge` sends, found in a recording by
 * its digest; PostgreSQL's own reading of a Task event insert; the counts
 * that compare every link with its event; and rows of the shape charges had
 * before the link existed.
 */
import { readFile } from "node:fs/promises";
import type { SharedDb } from "@sokosumi/database";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { Client, Pool } from "pg";
import { v7 as uuidv7 } from "uuid";
import { expect, vi } from "vitest";
import { restoreEventDebitCatalog } from "@/test/historical-task-event-database";
import type { Network } from "../lib/network";
import { historyReadsLinkReverseSql } from "../test-fixtures/history-reads-link-reverse";
import { comparingRecordedSql, recordingBaseline } from "./parity-baseline";
import { copyPostgresTestDatabase } from "./postgres-database-copy";
import { type Statement, statementDigest } from "./spend-comparison";
import { onSplitLayout, testSchemaNames } from "./split-layout";

/** The Networks whose tables this run has: Preprod's are Mainnet's on today's layout. */
export const LINK_NETWORKS: readonly Network[] = onSplitLayout
  ? ["mainnet", "preprod"]
  : ["mainnet"];

const names = testSchemaNames();
const schemaOf = (network: Network) =>
  network === "preprod"
    ? names.DATABASE_SCHEMA_PREPROD
    : names.DATABASE_SCHEMA_MAINNET;
const sharedName = (table: string) =>
  `"${names.DATABASE_SCHEMA_SHARED}"."${table}"`;
const networkName = (network: Network, table: string) =>
  `"${schemaOf(network)}"."${table}"`;

/**
 * The link insert as the driver sends it, with Mainnet's schema written as
 * today's (`statementDigest` does the same to what it is given).
 * `helpers/task-event-charge-link.postgres.test.ts` holds the helper to it.
 */
const LINK_INSERT =
  'INSERT INTO "public"."task_event_charge" ("taskEventId", "network", "transactionId") VALUES ($1, $2, $3)';

/** The digest of a Network's link insert. */
export function chargeLinkDigest(network: Network): string {
  return statementDigest(
    network === "preprod"
      ? LINK_INSERT.replace('"public".', `"${schemaOf("preprod")}".`)
      : LINK_INSERT,
  );
}

/** The Network whose link insert this statement is, by its digest. */
export function chargeLinkNetwork(
  sql: string | undefined,
): Network | undefined {
  if (sql === undefined) return undefined;
  const digest = statementDigest(sql);
  return LINK_NETWORKS.find((network) => chargeLinkDigest(network) === digest);
}

/** A client of its own, outside Core's pool, in autocommit. */
async function withClient<T>(run: (db: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    return await run(db);
  } finally {
    await db.end();
  }
}

/** Physical event columns, read independently of Core's generated client. */
export async function physicalTaskEvents(taskId: string) {
  return withClient(async (db) => {
    const { rows } = await db.query<{
      id: string;
      status: string | null;
      network: string | null;
      transactionId: string | null;
    }>(
      `SELECT id, status, network, "transactionId" FROM ${sharedName("taskEvent")}
       WHERE "taskId" = $1 ORDER BY "createdAt", id`,
      [taskId],
    );
    return rows;
  });
}

/** Core uses a separate pool whose effective role may use only the live event columns. */
export async function withEventColumnPrivileges<T>(
  pool: Pool,
  run: (restricted: Pool) => Promise<T>,
): Promise<T> {
  const role = "event_cols_" + uuidv7().replaceAll("-", "");
  return withClient(async (owner) => {
    const table = sharedName("taskEvent");
    const { rows } = await owner.query<{ name: string }>(
      `SELECT quote_ident(attname) AS name FROM pg_attribute
       WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
         AND attname <> 'transactionId' ORDER BY attnum`,
      [table],
    );
    const columns = rows.map(({ name }) => name).join(", ");
    const schemas = [
      ...new Set([
        names.DATABASE_SCHEMA_SHARED,
        ...LINK_NETWORKS.map(schemaOf),
      ]),
    ]
      .map((s) => '"' + s + '"')
      .join(", ");
    await owner.query(`CREATE ROLE ${role} NOLOGIN NOINHERIT`);
    try {
      await owner.query(`GRANT USAGE ON SCHEMA ${schemas} TO ${role};
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schemas} TO ${role};
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schemas} TO ${role};
        REVOKE ALL ON ${table} FROM ${role};
        GRANT DELETE, SELECT (${columns}), INSERT (${columns}), UPDATE (${columns})
          ON ${table} TO ${role}`);
      const restricted = new Pool({
        connectionString: process.env.DATABASE_URL,
        options: "-c role=" + role,
      });
      const checkout = vi
        .spyOn(pool, "connect")
        .mockImplementation(restricted.connect.bind(restricted));
      try {
        expect(
          (await restricted.query("SELECT current_user AS role")).rows,
        ).toEqual([{ role }]);
        for (const statement of [
          `SELECT "transactionId" FROM ${table}`,
          `SELECT * FROM ${table}`,
          `UPDATE ${table} SET "transactionId" = NULL WHERE false`,
          `INSERT INTO ${table} ("transactionId") SELECT NULL WHERE false`,
        ])
          await expect(restricted.query(statement)).rejects.toMatchObject({
            code: "42501",
          });
        await restricted.query(`SELECT ${columns} FROM ${table} LIMIT 0`);
        await restricted.query(
          `INSERT INTO ${table} (${columns}) SELECT ${columns} FROM ${table} WHERE false`,
        );
        await restricted.query(
          `UPDATE ${table} SET ${rows.map(({ name }) => name + "=" + name).join(", ")} WHERE false`,
        );
        return await run(restricted);
      } finally {
        checkout.mockRestore();
        await restricted.end();
      }
    } finally {
      await owner.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    }
  });
}

interface InsertedEvent {
  id: unknown;
  network: unknown;
}
interface Plan {
  "Node Type"?: string;
  Operation?: string;
  "Relation Name"?: string;
  Output?: string[];
  Plans?: Plan[];
}
interface InsertPlan {
  relation: string;
  /** One expression per column of the table, in the table's column order. */
  row: string[];
}
/** Per statement text: the insert PostgreSQL plans for it, if it is one. */
const insertPlans = new Map<string, InsertPlan | null>();

/**
 * The table a statement inserts into and the row it inserts, as PostgreSQL
 * plans the statement: nothing is read from the SQL text. Null for any other
 * statement.
 */
async function insertPlan(db: Client, sql: string): Promise<InsertPlan | null> {
  const known = insertPlans.get(sql);
  if (known !== undefined) return known;
  let found: InsertPlan | null = null;
  try {
    const { rows } = await db.query(
      `EXPLAIN (GENERIC_PLAN, VERBOSE, FORMAT JSON) ${sql}`,
    );
    const { Plan: plan } = (rows[0] as { "QUERY PLAN": [{ Plan: Plan }] })[
      "QUERY PLAN"
    ][0];
    if (
      plan["Node Type"] === "ModifyTable" &&
      plan.Operation === "Insert" &&
      plan["Relation Name"]
    ) {
      found = {
        relation: plan["Relation Name"],
        row: plan.Plans?.[0]?.Output ?? [],
      };
    }
  } catch (error) {
    // Not a statement with a plan (BEGIN, COMMIT, SET), or one whose
    // parameter types only its bound values give: no insert.
    const { code } = error as { code?: string };
    if (code !== "42601" && code !== "42P18") throw error;
  }
  insertPlans.set(sql, found);
  return found;
}

/** The table each statement inserts into, null for any other statement. */
export async function insertedInto(
  statements: readonly Statement[],
): Promise<(string | null)[]> {
  return withClient(async (db) => {
    const relations: (string | null)[] = [];
    for (const { sql } of statements) {
      relations.push((await insertPlan(db, sql))?.relation ?? null);
    }
    return relations;
  });
}

/** The Task event table's columns, in the table's column order. */
let eventColumns: string[] | undefined;

/**
 * Whether the statement inserts one Task event, and with which id, tag and
 * debit: the planned row holds a parameter where the statement binds one.
 * Null for any other statement.
 */
async function insertedEvent(
  db: Client,
  statement: Statement,
): Promise<InsertedEvent | null> {
  const plan = await insertPlan(db, statement.sql);
  if (plan?.relation !== "taskEvent") return null;
  eventColumns ??= (
    await db.query<{ attname: string }>(
      `SELECT attname FROM pg_attribute
       WHERE attrelid = $1::regclass AND attnum > 0 ORDER BY attnum`,
      [sharedName("taskEvent")],
    )
  ).rows.map((column) => column.attname);
  const bound = (column: string) => {
    const expression = plan.row[eventColumns?.indexOf(column) ?? -1];
    if (expression === "NULL::text") return null;
    const parameter = /^\$(\d+)$/.exec(expression ?? "");
    if (!parameter) {
      throw new Error(
        `A Task event insert sets "${column}" to ${expression}: ${statement.sql}`,
      );
    }
    return statement.values[Number(parameter[1]) - 1];
  };
  if (eventColumns.includes("transactionId"))
    expect(bound("transactionId")).toBeNull();
  return { id: bound("id"), network: bound("network") };
}

export interface ChargeLink {
  taskEventId: unknown;
  network: unknown;
  transactionId: unknown;
}

const recordedDebits = new Map<string, string>();

/**
 * The transactions as recorded, without their link inserts, and the links
 * taken out. Checked on the way: every Task event inserted with a debit is
 * directly followed by one link insert, whose three values are that event's
 * id, `network` and that event's debit id, and that event is tagged
 * `network`, or by the ROLLBACK of an insert that was refused; no link insert
 * stands anywhere else.
 */
export async function withoutChargeLinks<S extends Statement>(
  transactions: S[][],
  network: Network,
): Promise<{ transactions: S[][]; links: ChargeLink[] }> {
  const links: ChargeLink[] = [];
  const kept = await withClient(async (db) => {
    const out: S[][] = [];
    for (const transaction of transactions) {
      const rest: S[] = [];
      let debitId: unknown;
      for (const [at, statement] of transaction.entries()) {
        const before = transaction[at - 1];
        const event = before ? await insertedEvent(db, before) : null;
        const plan = await insertPlan(db, statement.sql);
        if (plan?.relation === "Transaction" && plan.row[0] === "$1") {
          debitId = statement.values[0];
        }
        if (chargeLinkNetwork(statement.sql)) {
          expect(
            {
              linkOf: chargeLinkNetwork(statement.sql),
              values: statement.values,
              tag: event?.network,
            },
            `the link insert at ${at} follows its event's insert`,
          ).toEqual({
            linkOf: network,
            values: [event?.id, network, debitId],
            tag: network,
          });
          expect(debitId).toEqual(expect.any(String));
          if (transaction.at(-1)?.sql === "COMMIT")
            recordedDebits.set(String(event?.id), String(debitId));
          debitId = undefined;
          links.push({
            taskEventId: statement.values[0],
            network: statement.values[1],
            transactionId: statement.values[2],
          });
          continue;
        }
        // An event insert that PostgreSQL refused ends its transaction: the
        // ROLLBACK is the next statement, and no link was due.
        if (event && event.network !== null && statement.sql !== "ROLLBACK") {
          throw new Error(
            `The Task event ${String(event.id)} was inserted with a debit and no link insert follows it`,
          );
        }
        rest.push(statement);
      }
      const last = transaction.at(-1);
      const lastEvent = last ? await insertedEvent(db, last) : null;
      if (lastEvent && lastEvent.network !== null) {
        throw new Error("A transaction ends on a charged Task event's insert");
      }
      out.push(rest);
    }
    return out;
  });
  return { transactions: kept, links };
}

/**
 * `withoutChargeLinks` for a recorded comparison with `origin/main`, which
 * sent no link: the transactions without their link inserts, each held to
 * its place and its values, and every event read back after them (`events`)
 * has exactly its link row when it has a debit, and none when it has not.
 */
export async function transactionsWithoutChargeLinks<S extends Statement>(
  transactions: S[][],
  events: readonly { id: string }[],
  network: Network = "mainnet",
): Promise<S[][]> {
  if (!comparingRecordedSql() && !recordingBaseline()) {
    const byNetwork = await chargeLinksOf(events.map(({ id }) => id));
    for (const other of LINK_NETWORKS.filter((name) => name !== network))
      expect(byNetwork[other]).toEqual([]);
    // The fixture compares each event's persisted debit from fixtureChargeIds.
    return transactions;
  }
  const kept = await withoutChargeLinks(transactions, network);
  const charged = events
    .flatMap(({ id }) => {
      const transactionId = recordedDebits.get(id);
      return transactionId ? [{ taskEventId: id, transactionId }] : [];
    })
    .sort((a, b) => a.taskEventId.localeCompare(b.taskEventId));
  expect(await chargeLinksOf(events.map((event) => event.id))).toEqual({
    ...Object.fromEntries(LINK_NETWORKS.map((on) => [on, []])),
    [network]: charged,
  });
  return kept.transactions;
}

export interface ChargeLinkCounts {
  charged_without_link: number;
  column_names_missing_debit: number;
  link_differs_from_column: number;
  link_differs_from_tag: number;
}

/**
 * The gate's statement for a Network. Today's layout: every event against the
 * one link table. The split layout: the events the Network's table links, and
 * the events that are the Network's by their tag (no tag is Mainnet's).
 */
export function chargeLinkGateSql(network: Network): string {
  return `SELECT
  count(*) FILTER (WHERE e."transactionId" IS NOT NULL AND t.id IS NOT NULL AND c."taskEventId" IS NULL AND e."createdAt" >= $1)::int AS charged_without_link,
  count(*) FILTER (WHERE c."taskEventId" IS NOT NULL AND e."transactionId" IS DISTINCT FROM c."transactionId")::int AS link_differs_from_column,
  count(*) FILTER (WHERE c."taskEventId" IS NOT NULL AND e."network" IS DISTINCT FROM c."network")::int AS link_differs_from_tag,
  count(*) FILTER (WHERE e."transactionId" IS NOT NULL AND t.id IS NULL)::int AS column_names_missing_debit
FROM ${sharedName("taskEvent")} e
LEFT JOIN ${networkName(network, "Transaction")} t ON t.id = e."transactionId"
LEFT JOIN ${networkName(network, "task_event_charge")} c ON c."taskEventId" = e."id"${
    onSplitLayout
      ? `\nWHERE c."taskEventId" IS NOT NULL OR e."network" ${network === "preprod" ? "=" : "IS DISTINCT FROM"} 'preprod'`
      : ""
  }`;
}

/**
 * Per Network of this run: charged events written since `since` without a
 * link, links whose debit is not their event's, and links whose Network is
 * not their event's tag. All zero when every charge wrote its link.
 * An event whose debit no longer exists is counted separately, at any age.
 */
export async function chargeLinkGate(
  since: Date,
): Promise<Partial<Record<Network, ChargeLinkCounts>>> {
  return withClient(async (db) => {
    const counts: Partial<Record<Network, ChargeLinkCounts>> = {};
    for (const network of LINK_NETWORKS) {
      const { rows } = await db.query<ChargeLinkCounts>(
        chargeLinkGateSql(network),
        [since],
      );
      counts[network] = rows[0];
    }
    return counts;
  });
}

/** After the writer cut, every newly linked event has a tag, a debit and a NULL legacy column. */
export async function assertCurrentChargeLinks(
  since: Date,
  taskIds: readonly string[],
) {
  await withClient(async (db) => {
    const { rows } = await db.query(
      `SELECT count(*)::int AS legacy FROM ${sharedName("taskEvent")}
       WHERE "createdAt" >= $1 AND "taskId" = ANY($2::text[]) AND "transactionId" IS NOT NULL`,
      [since, taskIds],
    );
    expect(rows).toEqual([{ legacy: 0 }]);
    for (const network of LINK_NETWORKS) {
      const result = await db.query(
        `SELECT count(*)::int AS invalid FROM ${networkName(network, "task_event_charge")} l
         LEFT JOIN ${sharedName("taskEvent")} e ON e.id=l."taskEventId" AND e.network=l.network
         LEFT JOIN ${networkName(network, "Transaction")} d ON d.id=l."transactionId"
         WHERE l.network <> $1 OR e.id IS NULL OR d.id IS NULL`,
        [network],
      );
      expect(result.rows).toEqual([{ invalid: 0 }]);
    }
  });
}

/** What `chargeLinkGate` answers when every charge wrote its link. */
export const EVERY_CHARGE_LINKED = Object.fromEntries(
  LINK_NETWORKS.map((network) => [
    network,
    {
      charged_without_link: 0,
      column_names_missing_debit: 0,
      link_differs_from_column: 0,
      link_differs_from_tag: 0,
    },
  ]),
);

/** Every link of the events, per Network of this run. */
export async function chargeLinksOf(
  taskEventIds: readonly string[],
): Promise<Record<string, { taskEventId: string; transactionId: string }[]>> {
  return withClient(async (db) => {
    const found: Record<
      string,
      { taskEventId: string; transactionId: string }[]
    > = {};
    for (const network of LINK_NETWORKS) {
      const { rows } = await db.query(
        `SELECT "taskEventId", "transactionId" FROM ${networkName(network, "task_event_charge")}
         WHERE "taskEventId" = ANY($1::text[]) AND "network" = $2 ORDER BY 1`,
        [taskEventIds, network],
      );
      found[network] = rows;
    }
    return found;
  });
}

/** Restore the public charge id to fixture snapshots on both database layouts. */
export async function fixtureChargeIds<E extends { id: string }>(events: E[]) {
  const links = Object.values(
    await chargeLinksOf(events.map(({ id }) => id)),
  ).flat();
  const charges = new Map(
    links.map((link) => [link.taskEventId, link.transactionId]),
  );
  return events.map((event) => ({
    ...event,
    transactionId: charges.get(event.id) ?? null,
  }));
}

/** How many links each Network's table holds. */
export async function chargeLinkTotals(): Promise<Record<string, number>> {
  return withClient(async (db) => {
    const totals: Record<string, number> = {};
    for (const network of LINK_NETWORKS) {
      const { rows } = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${networkName(network, "task_event_charge")}`,
      );
      totals[network] = rows[0]?.n ?? 0;
    }
    return totals;
  });
}

/**
 * Charged events as releases before the link wrote them, on a Task of their
 * own, a day old: one without a tag and one tagged `mainnet`, each with its
 * Mainnet debit in the column and no link. On the split layout Preprod holds
 * a debit under each of the two ids as well, and a third event, tagged
 * `preprod`, names the first id in its column, again without a link.
 * `remove` deletes them.
 */
export async function seedChargesWithoutLinks(taskId: string, userId: string) {
  const ids = {
    untaggedEvent: uuidv7(),
    mainnetEvent: uuidv7(),
    preprodEvent: uuidv7(),
    untaggedDebit: uuidv7(),
    mainnetDebit: uuidv7(),
  };
  const debits = [ids.untaggedDebit, ids.mainnetDebit];
  await withClient(async (db) => {
    for (const network of LINK_NETWORKS) {
      await db.query(
        `INSERT INTO ${networkName(network, "Transaction")} (id, amount, "userId", "updatedAt")
         SELECT id, -1, $2, now() FROM unnest($1::text[]) AS debit(id)`,
        [debits, userId],
      );
    }
    const events = [
      [ids.untaggedEvent, ids.untaggedDebit, null],
      [ids.mainnetEvent, ids.mainnetDebit, "mainnet"],
      ...(onSplitLayout
        ? [[ids.preprodEvent, ids.untaggedDebit, "preprod"]]
        : []),
    ];
    for (const [id, debit, tag] of events) {
      await db.query(
        `INSERT INTO ${sharedName("taskEvent")} (id, "createdAt", "updatedAt", "taskId", cents, "transactionId", network)
         VALUES ($1, now() - interval '1 day', now(), $2, 1, $3, $4)`,
        [id, taskId, debit, tag],
      );
    }
  });
  return {
    ...ids,
    eventIds: [
      ids.untaggedEvent,
      ids.mainnetEvent,
      ...(onSplitLayout ? [ids.preprodEvent] : []),
    ],
    remove: () =>
      withClient(async (db) => {
        await db.query(
          `DELETE FROM ${sharedName("taskEvent")} WHERE id = ANY($1::text[])`,
          [[ids.untaggedEvent, ids.mainnetEvent, ids.preprodEvent]],
        );
        for (const network of LINK_NETWORKS) {
          await db.query(
            `DELETE FROM ${networkName(network, "Transaction")} WHERE id = ANY($1::text[])`,
            [debits],
          );
        }
      }),
  };
}

/** Bring the named fixture events to the tagged and linked shape of a settled charge. */
export async function linkFixtureEvents(
  db: Pick<SharedDb, "$executeRaw">,
  events: readonly (readonly [string, string])[],
  network: Network = "mainnet",
) {
  for (const [event, debit] of events) {
    await db.$executeRaw`INSERT INTO ${netTable(network, "task_event_charge")}
      ("taskEventId", network, "transactionId") VALUES (${event}, ${network}, ${debit})`;
  }
}

/** Seed a physical value written by an earlier release. */
export function setHistoricalEventDebit(
  db: Pick<SharedDb, "$executeRaw">,
  eventId: string,
  debit: string | null,
) {
  return db.$executeRaw`UPDATE ${sharedTable("taskEvent")} SET "transactionId" = ${debit} WHERE id = ${eventId}`;
}

/** The shared-layout Prisma relation lookup for a page with no charged events. */
export const emptyTaskChargeRead = {
  text: 'SELECT "public"."task_event_charge"."taskEventId", "public"."task_event_charge"."network", "public"."task_event_charge"."transactionId" FROM "public"."task_event_charge" WHERE ("public"."task_event_charge"."taskEventId" IN (NULL) AND "public"."task_event_charge"."network" IN (NULL)) OFFSET $1',
  values: ["0"],
};
/** The runner submits this file as one simple query on an autocommit connection. */
export function readChargeBackfill() {
  return readFile(
    new URL(
      "../../../../packages/database/prisma/migrations/20261201070000_task_event_charge_backfill/migration.sql",
      import.meta.url,
    ),
    "utf8",
  );
}

export async function backfillDatabase() {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (!source) throw new Error("Missing PostgreSQL test database");
  const copy = await copyPostgresTestDatabase(source, "task_event_pick_test");
  const connect = async () => {
    const db = new Client({ connectionString: copy.url });
    await db.connect();
    return db;
  };
  // The backfill runs before History reads the link (slice 4): the copy gets
  // the bodies that read the event's column, as the database it meets has.
  const db = await connect();
  try {
    await restoreEventDebitCatalog(db);
    await db.query(
      historyReadsLinkReverseSql(onSplitLayout ? "split" : "today"),
    );
  } finally {
    await db.end();
  }
  return { ...copy, connect };
}

/** A Task whose History already reflects its old events. */
export async function seedBackfillTask(db: Client) {
  const user = uuidv7();
  const workspace = uuidv7();
  const task = uuidv7();
  await db.query(
    'INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$1,$2,true,now(),now())',
    [user, user + "@example.test"],
  );
  await db.query(
    'INSERT INTO workspace (id,"userId","updatedAt") VALUES ($1,$2,now())',
    [workspace, user],
  );
  await db.query(
    'INSERT INTO task (id,"workspaceId",name,"updatedAt") VALUES ($1,$2,$1,now())',
    [task, workspace],
  );
  return task;
}

export async function seedBackfillEvents(
  db: Client,
  task: string,
  count: number,
  tag: string | null = null,
) {
  const ids = Array.from({ length: count }, () => uuidv7());
  const debits = ids.map(() => uuidv7());
  await db.query(
    'INSERT INTO "Transaction" (id,amount,"updatedAt") SELECT id,-1,now() FROM unnest($1::text[]) id',
    [debits],
  );
  await db.query(
    `INSERT INTO "taskEvent" (id,"taskId","transactionId",network,"updatedAt","createdAt")
    SELECT id,$3,debit,$4,DATE '2025-01-01',DATE '2025-01-01' FROM unnest($1::text[],$2::text[]) e(id,debit)`,
    [ids, debits, task, tag],
  );
  return { ids, debits };
}
