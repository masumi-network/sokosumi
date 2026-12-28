/**
 * A Task event's charge and its link (`task_event_charge`), through Core's
 * `/v1` with a real Coworker key on a real PostgreSQL, on both layouts
 * (ticket 54, slice 2).
 *
 * - Every charge writes one link in its own transaction, the statement
 *   directly after the event's insert and before the claim's: the event's id,
 *   the Network of the charge and the event's debit. An event without a debit
 *   gets none.
 * - A serialization failure or a deadlock on the link insert is the
 *   transaction's conflict: retried, then answered 409.
 * - A statement that fails after the link leaves nothing of the charge.
 * - The event's column, the link and the Task's History amount agree after
 *   every step of a charge, a second one, a deleted debit, a deleted event
 *   and a charge that rolls back.
 * - Split layout only: a Preprod charge writes Preprod's link.
 *
 * Before the first case the database holds charged events of the shape
 * releases before the link wrote (`seedChargesWithoutLinks`): no tag and no
 * link, tagged `mainnet` and no link, and on the split layout a debit under
 * the same id on both Networks. They stay unlinked.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/routes/v1/tasks/[id]/events/post-charge-link.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  SEO_FULL_AUDIT_CREDITS,
  SEO_FULL_AUDIT_MARKUP_PERCENT,
} from "@sokosumi/utils";
import { ok } from "neverthrow";
import type { Pool, PoolClient } from "pg";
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
  pool: undefined as Pool | undefined,
  node: [] as string[],
  /** Whether a statement is a link insert: set once the helper is loaded. */
  isLink: (_sql: string): boolean => false,
  /** The next link insert is followed by a statement PostgreSQL fails. */
  failAfterLink: false,
  beforeSerializableWork: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  const { observePool } = await import("@/test/spend-comparison");
  return {
    ...actual,
    waitUntil: (promise: Promise<unknown>) => {
      outside.background.push(promise);
    },
    attachDatabasePool: (pool: Pool) => {
      outside.pool = pool;
      observePool(pool);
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
          if (
            outside.beforeSerializableWork &&
            text === "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE"
          ) {
            const beforeWork = outside.beforeSerializableWork;
            outside.beforeSerializableWork = undefined;
            await beforeWork();
          }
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
vi.mock("@/clients/masumi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/masumi")>()),
  masumiClients: (network: string) => ({
    payment: {
      createPurchaseFromMasumiTaskPayment: async () => {
        outside.node.push(`${network} create`);
        return ok({ id: `purchase-${network}` });
      },
    },
  }),
}));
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

import { taskPaymentClaimsGate } from "@sokosumi/database/network-rehearsal";
import { applyUserRules } from "@/helpers/user-deletion-crossing-rules";
import { readinessKey } from "@/lib/agent-catalog/readiness";
import { countCrossingKeyOrphans } from "@/lib/db/crossing-key-orphans";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import {
  assertCurrentChargeLinks,
  chargeLinkNetwork,
  chargeLinksOf,
  chargeLinkTotals,
  insertedInto,
  LINK_NETWORKS,
  physicalTaskEvents,
  seedChargesWithoutLinks,
  withEventColumnPrivileges,
  withoutChargeLinks,
} from "@/test/charge-link";
import { expectCoreLog } from "@/test/core-log";
import { observing, plain, statements } from "@/test/spend-comparison";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import { createCoreApp, ORIGIN } from "@/test-fixtures/core-session";
import {
  type Answer,
  client,
  coworkerOf,
  creditCosts,
  credits,
  keepControl,
  made,
  networkDb,
  owner,
  payment,
  RATE,
  removeMade,
  send,
  setControl,
  task,
} from "@/test-fixtures/preprod-task-payment";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 60_000;
/** Eight attempts wait about 4 s between them on real timers. */
const RETRIED_CASE_TIMEOUT = 90_000;
const V2_POLICY_ID = "67ab0c92c4ac1610895a1c965ee50aba41a8f1513b15240723b3bd0b";
const V2_CONTRACT = "addr1_charge_link_fixture_contract";

const names = testSchemaNames();
const linkTable = (network: Network) =>
  `"${network === "preprod" ? names.DATABASE_SCHEMA_PREPROD : names.DATABASE_SCHEMA_MAINNET}"."task_event_charge"`;

const record = made();
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let unit: string;
let started: Date;
let unlinked: Awaited<ReturnType<typeof seedChargesWithoutLinks>>;
/** The Task the unlinked charges of earlier releases are on, and its payer. */
let earlier: { payer: { id: string; workspaceId: string }; taskId: string };

async function post(
  taskId: string,
  body: unknown,
  network?: Network,
  mode = "",
): Promise<Answer> {
  const answer = await send(app, coworker.token, taskId, body, network, mode);
  while (outside.background.length > 0) {
    await Promise.allSettled(outside.background.splice(0));
  }
  return answer;
}

/** A Task's events with their column and tag, and each Network's links of them. */
async function charges(taskId: string) {
  const events = await physicalTaskEvents(taskId);
  return {
    events,
    links: await chargeLinksOf(events.map((event) => event.id)),
  };
}

/** No link on any Network. */
const NO_LINKS = Object.fromEntries(
  LINK_NETWORKS.map((network) => [network, []]),
);

/** What a payer and a Task hold of a charge: debits, events, links and claims. */
async function written(payerId: string, taskId: string) {
  const { events, links } = await charges(taskId);
  const money: Record<string, unknown> = {};
  for (const network of LINK_NETWORKS) {
    const db = networkDb(network);
    money[network] = {
      debits: await db.transaction.count({
        where: { userId: payerId, amount: { lt: 0n } },
      }),
      consumptions: await db.creditConsumption.count({
        where: { transaction: { userId: payerId } },
      }),
      claims: await db.taskPaymentClaim.count({
        where: { transaction: { userId: payerId } },
      }),
    };
  }
  return { events: events.length, links, money, node: [...outside.node] };
}

/** A Mainnet V2 payment of one unit on the fixture's purchase-ready source. */
function v2Payment() {
  return {
    ...payment(unit),
    agentIdentifier: `${V2_POLICY_ID}${"ab".repeat(29)}000002`,
    paymentSourceType: "Web3CardanoV2",
    supportedPaymentSourceIndex: 0,
    PaymentSource: {
      network: "Mainnet",
      policyId: V2_POLICY_ID,
      smartContractAddress: V2_CONTRACT,
    },
  };
}

/** A full audit of the Task at its approved terms, settled by its Coworker. */
async function fullAuditOf(
  taskId: string,
  payer: { id: string; workspaceId: string },
) {
  const audit = await prisma.seoAudit.create({
    data: {
      workspaceId: payer.workspaceId,
      createdById: payer.id,
      name: "Charge link fixture",
    },
  });
  const { id } = await prisma.projectSeoAnalysis.create({
    data: {
      auditId: audit.id,
      taskId,
      kind: "audit_full",
      idempotencyKey: randomUUID(),
      requestHash: randomUUID(),
      request: {
        price: {
          kind: "cost_plus",
          version: 1,
          minimumCredits: SEO_FULL_AUDIT_CREDITS,
          markupPercent: SEO_FULL_AUDIT_MARKUP_PERCENT,
        },
        fullAuditBillingContext: {
          ownerId: payer.id,
          workspaceId: payer.workspaceId,
          organizationId: null,
          projectId: null,
          coworkerId: coworker.id,
        },
      },
      requestedBy: payer.id,
    },
  });
  record.removals.push(async () => {
    await prisma.projectSeoAnalysis.deleteMany({ where: { id } });
    await prisma.seoAudit.deleteMany({ where: { id: audit.id } });
  });
  return {
    credits: SEO_FULL_AUDIT_CREDITS,
    status: "COMPLETED",
    fullAuditCost: {
      version: 1,
      gatewayMicroUsd: 0,
      directModelMicroUsd: 0,
      dataForSeoMicroUsd: 0,
      otherApiMicroUsd: 0,
    },
    expectedContext: {
      ownerId: payer.id,
      organizationId: null,
      workspaceId: payer.workspaceId,
    },
  };
}

/**
 * While `run` runs, PostgreSQL refuses the first `count` inserts into
 * Mainnet's link table with `sqlstate`, from a trigger of this file's own.
 * The count lives in a sequence, which a rolled-back attempt does not undo.
 * `run` is given a reader of it: the link inserts PostgreSQL has seen so far,
 * one per attempt of the charge.
 */
async function refusingLinkInserts(
  count: number,
  sqlstate: "40001" | "40P01",
  run: (attempts: () => Promise<number | undefined>) => Promise<void>,
) {
  const db = await client();
  const attempts = async () =>
    (
      await db.query<{ seen: number }>(
        "SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS seen FROM public.charge_link_test_attempts",
      )
    ).rows[0]?.seen;
  const drop = async () => {
    await db.query(
      `DROP TRIGGER IF EXISTS charge_link_test_conflict ON ${linkTable("mainnet")}`,
    );
    await db.query("DROP FUNCTION IF EXISTS public.charge_link_test_conflict");
    await db.query("DROP SEQUENCE IF EXISTS public.charge_link_test_attempts");
  };
  try {
    await drop();
    await db.query("CREATE SEQUENCE public.charge_link_test_attempts");
    await db.query(
      `CREATE FUNCTION public.charge_link_test_conflict() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN
         IF nextval('public.charge_link_test_attempts') <= TG_ARGV[0]::int THEN
           RAISE EXCEPTION 'refused by the charge link test' USING ERRCODE = TG_ARGV[1];
         END IF;
         RETURN NEW;
       END $$`,
    );
    await db.query(
      `CREATE TRIGGER charge_link_test_conflict BEFORE INSERT ON ${linkTable("mainnet")}
       FOR EACH ROW EXECUTE FUNCTION public.charge_link_test_conflict('${count}', '${sqlstate}')`,
    );
    await run(attempts);
  } finally {
    await drop();
    await db.end();
  }
}

/** The sum of a Task's debits by its events' column, by its links, and as History stores it. */
async function amounts(taskId: string) {
  const db = await client();
  try {
    const shared = `"${names.DATABASE_SCHEMA_SHARED}"`;
    const mainnet = `"${names.DATABASE_SCHEMA_MAINNET}"`;
    const {
      rows: [row],
    } = await db.query(
      `SELECT
         (SELECT COALESCE(SUM(-t.amount), 0)::text FROM ${shared}."taskEvent" e
            JOIN ${mainnet}."Transaction" t ON t.id = e."transactionId"
           WHERE e."taskId" = $1) AS "column",
         (SELECT COALESCE(SUM(-t.amount), 0)::text FROM ${shared}."taskEvent" e
            JOIN ${mainnet}.task_event_charge c ON c."taskEventId" = e.id
            JOIN ${mainnet}."Transaction" t ON t.id = c."transactionId"
           WHERE e."taskId" = $1) AS "link",
         (SELECT COALESCE(amount, 0)::text FROM ${shared}.history
           WHERE kind = 'TASK' AND "entityId" = $1) AS "history"`,
      [taskId],
    );
    return row as { column: string; link: string; history: string };
  } finally {
    await db.end();
  }
}

const everyAmount = (value: number) => {
  const cents = String(credits(value));
  return { column: "0", link: cents, history: cents };
};

describe.runIf(enabled)("A Task event's charge and its link", () => {
  beforeAll(async () => {
    outside.isLink = (sql) => chargeLinkNetwork(sql) !== undefined;
    app = createCoreApp();
    coworker = await coworkerOf(record);
    unit = await creditCosts(record, LINK_NETWORKS);
    await keepControl(record);
    if (onSplitLayout) await setControl("open", "10");
    // Mainnet's V2 source is purchase-ready, as its readiness sync records it.
    const where = { key: readinessKey("mainnet", "cardanoV2") };
    const before = await prisma.syncMetadata.findUnique({ where });
    const cursorId = JSON.stringify([
      { policyId: V2_POLICY_ID, smartContractAddress: V2_CONTRACT },
    ]);
    await prisma.syncMetadata.upsert({
      where,
      create: { ...where, cursorId, lastSyncedAt: new Date() },
      update: { cursorId, lastSyncedAt: new Date() },
    });
    record.removals.push(() =>
      before
        ? prisma.syncMetadata.update({ where, data: before })
        : prisma.syncMetadata.deleteMany({ where }),
    );
    const payer = await owner(record, 20);
    earlier = { payer, taskId: await task(record, payer, coworker.id) };
    unlinked = await seedChargesWithoutLinks(earlier.taskId, payer.id);
    record.removals.push(unlinked.remove);
    started = new Date();
  }, SETUP_TIMEOUT);

  beforeEach(() => {
    outside.node.length = 0;
    outside.failAfterLink = false;
  });

  afterAll(async () => {
    await removeMade(record);
  }, SETUP_TIMEOUT);

  it.each(["comment", "pause", "paid", "settlement"] as const)(
    "loads the created %s response inside its original statement budget",
    async (kind) => {
      const payer = await owner(
        record,
        kind === "pause" ? 0 : SEO_FULL_AUDIT_CREDITS,
      );
      const taskId = await task(record, payer, coworker.id);
      const body =
        kind === "settlement"
          ? await fullAuditOf(taskId, payer)
          : kind === "comment"
            ? { comment: "shared" }
            : { credits: 1 };
      const mode = kind === "settlement" ? "/seo-settlement-v1" : "";
      await prisma.coworkerApiKey.updateMany({
        where: { coworkerId: coworker.id },
        data: { lastUsedAt: new Date(Date.now() + 86_400_000) },
      });
      const { outcome, log } = await observing(async () => {
        const response = await app.request(
          ORIGIN + "/v1/tasks/" + taskId + "/events" + mode,
          {
            method: "POST",
            headers: {
              origin: ORIGIN,
              "content-type": "application/json",
              authorization: "Bearer " + coworker.token,
            },
            body: JSON.stringify(body),
          },
        );
        while (outside.background.length)
          await Promise.allSettled(outside.background.splice(0));
        expect(response.status).toBe(kind === "pause" ? 422 : 201);
        return response.text();
      });
      expect(typeof outcome).toBe("string");
      const bodyBytes = String(
        plain(
          outcome,
          new Map([
            [coworker.id, "<coworker>"],
            [taskId, "<task>"],
            [payer.id, "<owner>"],
          ]),
        ),
      );
      // SHA-256 of the complete normalized response, including agentName: null.
      // Set CREATED_EVENT_RESPONSES_OUT to inspect bodies and SQL separately.
      const baseBodies = {
        paid: "2c6dd28b9590838b3387ebbf8c1d9797ee4ec99dfedb96fbce5b9caef856f219",
        comment:
          "0a451baa2fe30d3d05473a5db23eac62b01044e6dec1ad70c1bd5f88c687ee54",
        pause:
          "a9429e4a47f07a3e2e8a41b0ea4a71a97959d7b57bde9196e6c568ebc9f741a0",
        settlement:
          "9509cc3fdeedcb17e836406d6870a00f1bb4146404fc60b857d12449096aea29",
      };
      const directory = process.env.CREATED_EVENT_RESPONSES_OUT;
      if (directory) {
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, kind + ".body"), bodyBytes);
        writeFileSync(
          join(directory, kind + ".sql.json"),
          JSON.stringify(
            log.map(({ text }) => text),
            null,
            2,
          ),
        );
      }
      expect(createHash("sha256").update(bodyBytes).digest("hex")).toBe(
        baseBodies[kind],
      );
      // A charge reads once for the Soko Bots whose daily limit covers the Task.
      const base = onSplitLayout
        ? { comment: 17, pause: 21, paid: 25, settlement: 38 }
        : { comment: 17, pause: 22, paid: 26, settlement: 38 };
      const paid = kind === "paid" || kind === "settlement";
      // Today's paid response loads the link in place of the debit's amount.
      const added = kind === "settlement" || (paid && onSplitLayout);
      expect(log).toHaveLength(base[kind] + Number(added));
      if (paid) {
        const sent = statements(log, { asSent: true });
        const payment = sent.transactions.find((tx) =>
          tx.some(({ sql }) => chargeLinkNetwork(sql)),
        );
        expect(payment).toBeDefined();
        const insert = payment!.findIndex(({ sql }) => chargeLinkNetwork(sql));
        const linkRead = payment!.findIndex(
          ({ sql }) =>
            sql.startsWith("SELECT") && sql.includes(linkTable("mainnet")),
        );
        expect(linkRead).toBeGreaterThan(insert);
        expect(payment!.at(-1)?.sql).toBe("COMMIT");
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "links only the new event of a Task that holds charges without links",
    async () => {
      const answer = await post(earlier.taskId, { credits: 2 });
      expect(answer.status).toBe(201);
      const { events, links } = await charges(earlier.taskId);
      const fresh = events.filter(
        (event) => !unlinked.eventIds.includes(event.id),
      );
      expect(fresh).toMatchObject([{ network: "mainnet" }]);
      expect(links).toEqual({
        ...NO_LINKS,
        mainnet: [
          {
            taskEventId: fresh[0]?.id,
            transactionId: answer.body.data?.transactionId,
          },
        ],
      });
      // A charge without a link counts nothing in the Task's amount (slice 4).
      expect((await amounts(earlier.taskId)).history).toBe(String(credits(2)));
    },
    CASE_TIMEOUT,
  );

  it(
    "serves a free and a paid Task event with access to the live columns",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      await withEventColumnPrivileges(outside.pool!, async () => {
        expect((await post(taskId, { comment: "Free" })).status).toBe(201);
        const paid = await post(taskId, { credits: 1 });
        expect(paid.status).toBe(201);
        const debit = await networkDb("mainnet").transaction.findFirstOrThrow({
          where: { userId: payer.id, amount: { lt: 0n } },
        });
        expect(paid.body.data?.transactionId).toBe(debit.id);
        const event = await prisma.taskEvent.findUniqueOrThrow({
          where: { id: String(paid.body.data?.id) },
          include: { task: true },
        });
        expect(event.task.id).toBe(taskId);
      });
    },
    CASE_TIMEOUT,
  );

  it(
    "checks claims and sweeps a debit using the live event columns",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const receipt = await post(taskId, { credits: 1 });
      expect(receipt.status).toBe(201);
      const eventId = String(receipt.body.data?.id);
      const debit = String(receipt.body.data?.transactionId);
      const otherDebit = randomUUID();
      const ghost = randomUUID();
      const ghostDebit = randomUUID();
      const db = await client();
      const ledger = '"' + names.DATABASE_SCHEMA_MAINNET + '"';
      try {
        await db.query(
          `INSERT INTO ${ledger}."Transaction" (id, amount, "updatedAt") VALUES ($1, -1, now())`,
          [otherDebit],
        );
        await db.query(
          `INSERT INTO ${ledger}.task_payment_claim
        (id, "updatedAt", network, "blockchainIdentifier", "purchasePayload", "taskEventId", "transactionId")
        VALUES ($1, now(), 'Mainnet', $1, '{}', $2, $3), ($4, now(), 'Preprod', $4, '{}', NULL, $5)`,
          [randomUUID(), eventId, debit, randomUUID(), otherDebit],
        );
        await db.query("BEGIN");
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          `INSERT INTO ${ledger}."Transaction" (id, amount, "updatedAt", "userId") VALUES ($1,-1,now(),$2)`,
          [ghostDebit, ghost],
        );
        await db.query("COMMIT");
        await withEventColumnPrivileges(outside.pool!, async (restricted) => {
          const operator = await restricted.connect();
          try {
            const claims = await taskPaymentClaimsGate(operator, {
              mainnet: names.DATABASE_SCHEMA_MAINNET,
              shared: names.DATABASE_SCHEMA_SHARED,
            });
            expect(claims.detail).toContain(
              "pending_tag_not_transaction_network = 1",
            );
            expect(claims.pass).toBe(false);
          } finally {
            operator.release();
          }
          const rows = await countCrossingKeyOrphans(prisma);
          expect(rows).toContainEqual({
            network: "mainnet",
            key: "Transaction.userId",
            count: 1n,
          });
          expect(
            rows.some(({ key }) => key === "taskEvent.transactionId"),
          ).toBe(false);
          const counts = await prisma.$transaction((tx) =>
            applyUserRules(tx, ghost, {
              taskIds: [],
              taskEventIds: [eventId],
              projectIds: [],
              sokoBotIds: [],
            }),
          );
          expect(counts["Transaction.userId"]).toBe(1);
          expect(counts).not.toHaveProperty(["taskEvent.transactionId"]);
        });
      } finally {
        await db.query("ROLLBACK");
        await db.query(
          `DELETE FROM ${ledger}.task_payment_claim WHERE "transactionId" IN ($1,$2)`,
          [debit, otherDebit],
        );
        await db.query(
          `DELETE FROM ${ledger}."Transaction" WHERE id IN ($1,$2)`,
          [otherDebit, ghostDebit],
        );
        await db.end();
      }
    },
    CASE_TIMEOUT,
  );

  it.each([
    ["credits only", () => ({ credits: 1 }), "", false],
    [
      "a Cardano V1 payment",
      () => ({ masumiPayment: payment(unit) }),
      "",
      true,
    ],
    ["a Cardano V2 payment", () => ({ masumiPayment: v2Payment() }), "", true],
    ["a full audit's settlement", null, "/seo-settlement-v1", false],
  ] as const)(
    "a paid Task event records one debit in its Network (%s)",
    async (_name, body, mode, claims) => {
      const payer = await owner(record, SEO_FULL_AUDIT_CREDITS);
      const taskId = await task(record, payer, coworker.id);
      const answer = await post(
        taskId,
        body ? body() : await fullAuditOf(taskId, payer),
        undefined,
        mode,
      );
      expect(answer.status).toBe(201);
      const { events, links } = await charges(taskId);
      const debits = await networkDb("mainnet").transaction.findMany({
        where: { userId: payer.id, amount: { lt: 0n } },
        select: { id: true, amount: true },
      });
      expect(debits).toHaveLength(1);
      const [debit] = debits;
      expect(events).toMatchObject([
        { network: "mainnet", transactionId: null },
      ]);
      expect(links).toEqual({
        ...NO_LINKS,
        mainnet: [{ taskEventId: events[0]?.id, transactionId: debit.id }],
      });
      expect(answer.body.data?.transactionId).toBe(debit.id);
      expect(await amounts(taskId)).toEqual({
        column: "0",
        link: String(-debit.amount),
        history: String(-debit.amount),
      });
      expect(
        await networkDb("mainnet").taskPaymentClaim.count({
          where: { transaction: { userId: payer.id } },
        }),
      ).toBe(claims ? 1 : 0);
    },
    CASE_TIMEOUT,
  );

  it(
    "writes no link for an event without a debit",
    async () => {
      const totals = await chargeLinkTotals();
      // A comment, a status alone, and a charge that pauses a chargeable Task.
      const payer = await owner(record, 0);
      const taskId = await task(record, payer, coworker.id);
      expect((await post(taskId, { comment: "no charge" })).status).toBe(201);
      expect((await post(taskId, { status: "INPUT_REQUIRED" })).status).toBe(
        201,
      );
      expect((await post(taskId, { status: "READY" })).status).toBe(201);
      const paused = await post(taskId, { credits: 1 });
      expect(paused.status).toBe(422);
      const quoted = await prisma.taskEvent.findFirstOrThrow({
        where: { taskId, status: "OUT_OF_CREDITS" },
        select: { cents: true },
      });
      expect(quoted.cents).toBe(credits(1));
      const { events, links } = await charges(taskId);
      expect(
        events.map((event) => [event.status, event.transactionId]),
      ).toEqual([
        [null, null],
        ["INPUT_REQUIRED", null],
        ["READY", null],
        ["OUT_OF_CREDITS", null],
      ]);
      expect(links).toEqual(NO_LINKS);

      // A refused charge: a finished Task keeps its status and gets no event.
      const done = await task(record, payer, coworker.id, "COMPLETED");
      expect((await post(done, { credits: 1 })).status).toBe(422);
      expect((await charges(done)).events).toEqual([]);

      // A payment reference that is already claimed: no event, debit or link.
      const funded = await owner(record);
      const first = await task(record, funded, coworker.id);
      const second = await task(record, funded, coworker.id);
      const masumiPayment = payment(unit);
      expect((await post(first, { masumiPayment })).status).toBe(201);
      const before = await written(funded.id, second);
      const again = await post(second, { masumiPayment });
      expect([again.status, again.body.message]).toEqual([
        409,
        "A task payment with this blockchainIdentifier already exists",
      ]);
      expect(await written(funded.id, second)).toEqual(before);
      expect(before).toMatchObject({ events: 0, links: NO_LINKS });

      // One link in all: the first payment's.
      expect(await chargeLinkTotals()).toEqual({
        ...totals,
        mainnet: (totals.mainnet ?? 0) + 1,
      });
    },
    CASE_TIMEOUT,
  );

  it(
    "sends the link directly after the event's insert and before the claim's, in the charge's one transaction",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const { outcome, log } = await observing(() =>
        post(taskId, { masumiPayment: payment(unit) }),
      );
      expect(outcome).toMatchObject({ status: 201 });
      const sent = statements(log, { asSent: true });
      const { links } = await withoutChargeLinks(sent.transactions, "mainnet");
      const { events } = await charges(taskId);
      expect(links).toEqual([
        {
          taskEventId: events[0]?.id,
          network: "mainnet",
          transactionId: (
            await networkDb("mainnet").transaction.findFirstOrThrow({
              where: { userId: payer.id, amount: { lt: 0n } },
            })
          ).id,
        },
      ]);
      // No link outside a transaction.
      expect(
        sent.outsideTransactions.filter(({ sql }) => chargeLinkNetwork(sql)),
      ).toEqual([]);
      const charge = sent.transactions.filter((transaction) =>
        transaction.some(({ sql }) => chargeLinkNetwork(sql)),
      );
      expect(charge).toHaveLength(1);
      const [transaction] = charge;
      if (!transaction) throw new Error("no charge transaction");
      const inserts = await insertedInto(transaction);
      const link = transaction.findIndex(({ sql }) => chargeLinkNetwork(sql));
      expect({
        first: transaction[0]?.sql,
        isolation: transaction[1]?.sql,
        last: transaction.at(-1)?.sql,
        debit: inserts.indexOf("Transaction") < inserts.indexOf("taskEvent"),
        event: inserts.indexOf("taskEvent"),
        linkTable: inserts[link],
        claimAfterLink: inserts.indexOf("task_payment_claim") > link,
      }).toEqual({
        first: "BEGIN",
        isolation: "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
        last: "COMMIT",
        debit: true,
        event: link - 1,
        linkTable: "task_event_charge",
        claimAfterLink: true,
      });
    },
    CASE_TIMEOUT,
  );

  it.each(["40001", "40P01"] as const)(
    "retries a charge whose link insert PostgreSQL refuses with %s, and answers 409 when every attempt is refused",
    async (sqlstate) => {
      const payer = await owner(record);
      const retried = await task(record, payer, coworker.id);
      await refusingLinkInserts(2, sqlstate, async (attempts) => {
        const answer = await post(retried, { credits: 1 });
        expect(answer.status).toBe(201);
        // Two refused attempts and the one that committed.
        expect(await attempts()).toBe(3);
        // The third attempt's rows only.
        expect(await written(payer.id, retried)).toMatchObject({
          events: 1,
          links: {
            mainnet: [{ transactionId: answer.body.data?.transactionId }],
          },
          money: { mainnet: { debits: 1, consumptions: 1 } },
        });
      });

      const refused = await task(record, payer, coworker.id);
      const before = await written(payer.id, refused);
      await refusingLinkInserts(8, sqlstate, async (attempts) => {
        const answer = await post(refused, { masumiPayment: payment(unit) });
        expect([answer.status, answer.body.kind, answer.body.message]).toEqual([
          409,
          "concurrency_conflict",
          "Task changed by a concurrent request. Please retry.",
        ]);
        // Every attempt the charge has, and no ninth.
        expect(await attempts()).toBe(8);
      });
      expect(await written(payer.id, refused)).toEqual(before);
      expect(before).toMatchObject({ events: 0, links: NO_LINKS, node: [] });
    },
    RETRIED_CASE_TIMEOUT,
  );

  // A long Serializable wait keeps other workers' predicate locks alive
  // and can exhaust PostgreSQL's shared lock table.
  it.runIf(process.env.RUN_HIRE_LOCK_HOLD === "true")(
    "answers 409 and writes nothing when a Task lock outlasts the transaction",
    async () => {
      expectCoreLog("warn", "Serializable database transaction expired");
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const before = await written(payer.id, taskId);
      const db = await client();
      let release: Promise<unknown> | undefined;
      try {
        outside.beforeSerializableWork = async () => {
          await db.query("BEGIN");
          await db.query(
            `LOCK TABLE "${names.DATABASE_SCHEMA_SHARED}"."task" IN ACCESS EXCLUSIVE MODE`,
          );
          // Hold the lock past Prisma's default 5-second transaction budget.
          release = db.query("SELECT pg_sleep(7); ROLLBACK");
        };
        const answer = await post(taskId, { credits: 1 });
        expect(release).toBeDefined();
        await release;
        expect([answer.status, answer.body.kind, answer.body.message]).toEqual([
          409,
          "concurrency_conflict",
          "The database transaction timed out. Please retry.",
        ]);
        expect(await written(payer.id, taskId)).toEqual(before);

        expect((await post(taskId, { credits: 1 })).status).toBe(201);
        expect(await written(payer.id, taskId)).toMatchObject({
          events: 1,
          money: { mainnet: { debits: 1, consumptions: 1 } },
        });
      } finally {
        outside.beforeSerializableWork = undefined;
        await db.end();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "leaves no debit, event, link, claim or node call when the statement after the link fails",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const before = await written(payer.id, taskId);
      outside.failAfterLink = true;
      const answer = await post(taskId, { masumiPayment: payment(unit) });
      expect(outside.failAfterLink).toBe(false);
      expect(answer.status).toBe(500);
      expect(await written(payer.id, taskId)).toEqual(before);
      expect(before).toMatchObject({
        events: 0,
        links: NO_LINKS,
        money: { mainnet: { debits: 0, consumptions: 0, claims: 0 } },
        node: [],
      });
    },
    CASE_TIMEOUT,
  );

  it(
    "keeps the column's sum, the link's sum and the Task's History amount equal at every step",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const db = await client();
      // Split layout: Preprod's debit under the first debit's id, linked to a
      // Preprod event of a Task of its own.
      let twin:
        | { taskId: string; taskEventId: string; transactionId: string }
        | undefined;
      try {
        const first = await post(taskId, { credits: 3 });
        expect(first.status).toBe(201);
        expect(await amounts(taskId)).toEqual(everyAmount(3));

        const second = await post(taskId, { credits: 4 });
        expect(second.status).toBe(201);
        expect(await amounts(taskId)).toEqual(everyAmount(7));

        const debit = first.body.data?.transactionId as string;
        if (onSplitLayout) {
          await networkDb("preprod").transaction.create({
            data: { id: debit, amount: -1n, userId: payer.id },
          });
          const twinTask = await task(record, payer, coworker.id);
          const event = await prisma.taskEvent.create({
            data: {
              taskId: twinTask,
              network: "preprod",
            },
            select: { id: true },
          });
          await db.query(
            `INSERT INTO ${linkTable("preprod")} ("taskEventId", "network", "transactionId") VALUES ($1, 'preprod', $2)`,
            [event.id, debit],
          );
          twin = {
            taskId: twinTask,
            taskEventId: event.id,
            transactionId: debit,
          };
        }

        // The first debit is deleted: its consumptions first, as a deletion does.
        await db.query(
          `DELETE FROM "${names.DATABASE_SCHEMA_MAINNET}".credit_consumption WHERE "transactionId" = $1`,
          [debit],
        );
        await db.query(
          `DELETE FROM "${names.DATABASE_SCHEMA_MAINNET}"."Transaction" WHERE id = $1`,
          [debit],
        );
        // The event's column is emptied by its key, which the split test
        // layout does not have: there the column keeps the deleted debit's
        // id, the sums do not count it, and Mainnet's gate counts the event.
        expect(await amounts(taskId)).toEqual(everyAmount(4));
        await assertCurrentChargeLinks(started, record.taskIds);
        // Preprod's event, link and debit under that id are as they were.
        if (twin) {
          expect(await charges(twin.taskId)).toEqual({
            events: [
              {
                id: twin.taskEventId,
                transactionId: null,
                network: "preprod",
                status: null,
              },
            ],
            links: {
              mainnet: [],
              preprod: [
                { taskEventId: twin.taskEventId, transactionId: debit },
              ],
            },
          });
          expect(
            await networkDb("preprod").transaction.count({
              where: { id: debit },
            }),
          ).toBe(1);
        }

        // The second event is deleted.
        await db.query(
          `DELETE FROM "${names.DATABASE_SCHEMA_SHARED}"."taskEvent" WHERE id = $1`,
          [second.body.data?.id],
        );
        expect(await amounts(taskId)).toEqual(everyAmount(0));

        // A charge that rolls back.
        outside.failAfterLink = true;
        expect((await post(taskId, { credits: 5 })).status).toBe(500);
        expect(await amounts(taskId)).toEqual(everyAmount(0));
        // The first event stays, with its tag and without a link.
        expect(await charges(taskId)).toMatchObject({
          events: [
            {
              id: first.body.data?.id,
              network: "mainnet",
              transactionId: null,
            },
          ],
          links: NO_LINKS,
        });
      } finally {
        // This case's rows only: on the split layout its first event would
        // stay a charge without a link in the file's last case.
        await db.query(
          `DELETE FROM "${names.DATABASE_SCHEMA_SHARED}"."taskEvent" WHERE "taskId" = ANY($1::text[])`,
          [twin ? [taskId, twin.taskId] : [taskId]],
        );
        if (twin) {
          await db.query(
            `DELETE FROM "${names.DATABASE_SCHEMA_PREPROD}"."Transaction" WHERE id = $1`,
            [twin.transactionId],
          );
        }
        await db.end();
      }
    },
    CASE_TIMEOUT,
  );

  it(
    "holds only History's trigger on each Network's link table, bound to that schema's function",
    async () => {
      const db = await client();
      try {
        for (const network of LINK_NETWORKS) {
          const { rows } = await db.query(
            `SELECT t.tgname, p.pronamespace = c.relnamespace AS own FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid
             WHERE t.tgrelid = $1::regclass AND NOT t.tgisinternal`,
            [linkTable(network)],
          );
          expect(rows, network).toEqual([
            { tgname: "history_task_event_charge_sync", own: true },
          ]);
        }
      } finally {
        await db.end();
      }
    },
    CASE_TIMEOUT,
  );

  describe.runIf(onSplitLayout)("on Preprod", () => {
    it.each([
      ["a credit charge", () => ({ credits: 2 }), "preprod", 0],
      [
        "a Cardano payment",
        () => ({ masumiPayment: payment(unit, "Preprod") }),
        undefined,
        1,
      ],
    ] as const)(
      "writes Preprod's link for %s and leaves Mainnet's table as it was",
      async (_name, body, header, claims) => {
        const payer = await owner(record);
        const taskId = await task(record, payer, coworker.id);
        const totals = await chargeLinkTotals();
        const answer = await post(taskId, body(), header);
        expect(answer.status).toBe(201);
        const { events, links } = await charges(taskId);
        expect(events).toMatchObject([
          { network: "preprod", transactionId: null },
        ]);
        expect(links).toEqual({
          mainnet: [],
          preprod: [
            {
              taskEventId: events[0]?.id,
              transactionId: answer.body.data?.transactionId,
            },
          ],
        });
        expect(await chargeLinkTotals()).toEqual({
          mainnet: totals.mainnet,
          preprod: (totals.preprod ?? 0) + 1,
        });
        // The link's debit is Preprod's price marker.
        expect(
          await networkDb("preprod").transaction.findMany({
            where: {
              userId: payer.id,
              id: String(answer.body.data?.transactionId),
            },
            select: { amount: true },
          }),
        ).toEqual([{ amount: -(claims ? RATE.preprod : credits(2)) }]);
        expect(
          await networkDb("preprod").taskPaymentClaim.count({
            where: { transaction: { userId: payer.id } },
          }),
        ).toBe(claims);
      },
      CASE_TIMEOUT,
    );
  });

  it("leaves every charge written since the file started with its link", async () => {
    await assertCurrentChargeLinks(started, record.taskIds);
    // The charges of earlier releases are as they were: unlinked.
    expect(await chargeLinksOf(unlinked.eventIds)).toEqual(NO_LINKS);
  });
});
