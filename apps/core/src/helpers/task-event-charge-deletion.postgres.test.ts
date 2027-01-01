/**
 * Core's deletions on rows whose charges carry a link (`task_event_charge`),
 * on a real PostgreSQL, on both layouts (ticket 54, slice 2).
 *
 * Each case charges Tasks through Core's `/v1` with a real Coworker key, then
 * runs one deletion twice on those same rows inside one transaction that is
 * rolled back: once as charged, and once after History's bodies were put back
 * to the ones that read the event's column and the links were removed, which
 * is the database a release without the link has. The answer, the rule counts
 * and every row of every other table must be equal. On the rows as charged:
 * no link is left for a deleted event or a deleted debit, and the event of a
 * deleted debit stays with its tag and, on today's layout, an empty column.
 *
 * - the payer's account (`prepareTasksForUserDeletion`),
 * - an Organization with its Workspace (`prepareOrganizationForDeletion`),
 * - a Soko Bot beside a charged Task (`deleteSokoBot`),
 * - a Soko Bot that created a charged Task (`deleteSokoBot`, which keeps
 *   the bot's row for it),
 * - a Task's row, which only the two deletions above and the database remove
 *   (the route archives).
 *
 * Before the first case the database holds charged events of the shape
 * releases before the link wrote (`seedChargesWithoutLinks`). On the split
 * layout Preprod holds, for another payer, a debit under the id of each
 * Mainnet debit a case deletes, linked to a Preprod event: it stays.
 *
 * It needs the database to itself, as CI gives each worker its own
 * (`POSTGRES_TEST_DATABASE_PER_WORKER`): it compares every table.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=… [DATABASE_SCHEMA_*=… SPLIT_LAYOUT_RUN=must-pass] pnpm --filter core test src/helpers/task-event-charge-deletion.postgres.test.ts
 */
// First: schemas built before this module loads have no `.openapi`, and the
// `/v1` router needs it on the ones `@sokosumi/utils` exports.
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { workspaceRepository } from "@sokosumi/database/repositories";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

type Tx = Prisma.TransactionClient;

const core = vi.hoisted(() => ({
  appliesTheRules: true,
  counts: {} as Record<string, number>,
  /** While set, Core's default client and its transactions are this one. */
  tx: undefined as Tx | undefined,
  background: [] as Promise<unknown>[],
}));
// The rules each deletion applies, with the rows each one touched counted.
vi.mock("./user-deletion-crossing-rules", async (importOriginal) => {
  const { recordedRules } = await import("@/test-fixtures/user-deletion-world");
  const actual =
    await importOriginal<typeof import("./user-deletion-crossing-rules")>();
  return {
    ...actual,
    ...recordedRules(
      {
        applyRulesAfterDelete: actual.applyRulesAfterDelete,
        applyJobRules: actual.applyJobRules,
        applyUserRules: actual.applyUserRules,
      },
      core,
    ),
  };
});
vi.mock("./workspace-deletion-crossing-rules", async (importOriginal) => {
  const { recordedRules } = await import("@/test-fixtures/user-deletion-world");
  const actual =
    await importOriginal<
      typeof import("./workspace-deletion-crossing-rules")
    >();
  return {
    ...actual,
    ...recordedRules(
      { applyOrganizationRules: actual.applyOrganizationRules },
      core,
    ),
  };
});
vi.mock("@/lib/db/prisma", async (importOriginal) => {
  const db = await importOriginal<typeof import("@/lib/db/prisma")>();
  return {
    ...db,
    default: new Proxy(db.default, {
      get: (target, property, receiver) =>
        core.tx
          ? Reflect.get(core.tx, property, receiver)
          : Reflect.get(target, property, receiver),
    }),
  };
});
vi.mock("@/lib/db/transaction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/transaction")>();
  return {
    ...actual,
    serializableTransaction: ((run, ...rest) =>
      core.tx
        ? run(core.tx)
        : actual.serializableTransaction(
            run,
            ...rest,
          )) satisfies typeof actual.serializableTransaction,
  };
});
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: (promise: Promise<unknown>) => {
    core.background.push(promise);
  },
}));
vi.mock(
  "@/services/polar-subscription-end.service",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/services/polar-subscription-end.service")
    >()),
    revokeCusoSubscription: vi.fn(async () => undefined),
    revokeSubscriptionsLeftByEnding: vi.fn(async () => undefined),
  }),
);
vi.mock("@/services/soko-bot-integrations.service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/services/soko-bot-integrations.service")
  >()),
  revokeSokoBotIntegrationAccounts: vi.fn(async () => ({ failed: [] })),
}));
vi.mock("@/helpers/chat-room-mention-status", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/chat-room-mention-status")
  >()),
  publishChatRoomMentionStatuses: vi.fn(async () => undefined),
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
  publishChatRoomsChanged: vi.fn(async () => undefined),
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

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { deleteSokoBot } from "@/services/soko-bot-deletion.service";
import {
  assertCurrentChargeLinks,
  chargeLinksOf,
  LINK_NETWORKS,
  seedChargesWithoutLinks,
} from "@/test/charge-link";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import { createCoreApp } from "@/test-fixtures/core-session";
import { digests, refusal } from "@/test-fixtures/crossing-key-comparison";
import { historyReadsLinkReverse } from "@/test-fixtures/history-reads-link-reverse";
import {
  coworkerOf,
  credits,
  made,
  networkDb,
  owner,
  removeMade,
  send,
  task,
} from "@/test-fixtures/preprod-task-payment";

import { prepareOrganizationForDeletion } from "./organization-deletion";
import { linkTaskEventCharge } from "./task-event-charge";
import { prepareTasksForUserDeletion } from "./user-deletion-tasks";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const SETUP_TIMEOUT = 60_000;
const CASE_TIMEOUT = 120_000;
const names = testSchemaNames();
const shared = (table: string) =>
  `"${names.DATABASE_SCHEMA_SHARED}"."${table}"`;
const network = (on: "mainnet" | "preprod", table: string) =>
  `"${on === "preprod" ? names.DATABASE_SCHEMA_PREPROD : names.DATABASE_SCHEMA_MAINNET}"."${table}"`;
const LINK_TABLES = LINK_NETWORKS.map((on) =>
  network(on, "task_event_charge").replaceAll('"', ""),
);

const record = made();
const organizationIds: string[] = [];
let app: ReturnType<typeof createCoreApp>;
let coworker: { id: string; token: string };
let started: Date;
let unlinked: Awaited<ReturnType<typeof seedChargesWithoutLinks>>;
/** Another payer, whose Preprod rows repeat a case's Mainnet ids. */
let bystander: { id: string; workspaceId: string };

/** A credit charge of the Task through the route; the event and its debit. */
async function charge(taskId: string, amount = 1) {
  const answer = await send(app, coworker.token, taskId, { credits: amount });
  while (core.background.length > 0) {
    await Promise.allSettled(core.background.splice(0));
  }
  expect(answer.status).toBe(201);
  const { id, transactionId } = answer.body.data as {
    id: string;
    transactionId: string;
  };
  return { taskEventId: id, transactionId };
}

/** An Organization with a seated member as its owner, a pool of credits, and a Task of the member. */
async function organizationTask(member: { id: string }) {
  const organizationId = `charge-link-deletion-${randomUUID()}`;
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Charge link deletion fixture",
      slug: organizationId,
      members: {
        create: {
          userId: member.id,
          role: "owner",
          seatAssignedAt: new Date(),
        },
      },
    },
  });
  organizationIds.push(organizationId);
  const workspace = await workspaceRepository.upsertOrganizationWorkspace({
    organizationId,
    tx: prisma,
  });
  await networkDb("mainnet").transaction.create({
    data: {
      amount: credits(5),
      organizationId,
      sourceCreditBucket: {
        create: {
          amount: credits(5),
          organizationId,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      },
    },
  });
  const created = await prisma.task.create({
    data: {
      ownerId: member.id,
      creatorUserId: member.id,
      organizationId,
      workspaceId: workspace.id,
      assigneeId: coworker.id,
      name: "Charge link deletion fixture",
      status: "RUNNING",
    },
  });
  return { organizationId, workspaceId: workspace.id, taskId: created.id };
}

/**
 * Split layout: a Preprod debit of the bystander under the Mainnet debit's
 * id, linked to a Preprod event of the bystander's Task.
 */
async function preprodTwin(transactionId: string) {
  if (!onSplitLayout) return null;
  const scope = createNetworkScope("preprod");
  await scope.networkDb.transaction.create({
    data: { id: transactionId, amount: -1n, userId: bystander.id },
  });
  const taskId = await task(record, bystander, coworker.id);
  const event = await prisma.taskEvent.create({
    data: { taskId, network: "preprod" },
    select: { id: true },
  });
  const link = { taskEventId: event.id, transactionId };
  await prisma.$transaction((tx) =>
    linkTaskEventCharge({ scope, tx, ...link }),
  );
  return link;
}

interface Side {
  answer: unknown;
  counts: Record<string, number>;
  tables: { name: string; digest: string }[];
}

/**
 * Runs `remove` twice on the committed rows, in one transaction that rolls
 * back: as charged, then with every link removed first. `read` reads the rows
 * as charged after the deletion.
 */
async function deletedTwice<T>(
  remove: (tx: Tx) => Promise<unknown>,
  read: (tx: Tx) => Promise<T>,
  // A Task whose debit survives: History sums it through its link, so that one
  // amount differs without links. It must keep the amount it had.
  survivingTaskId?: string,
) {
  const rollback = new Error("Roll back the deletion");
  const sides: Side[] = [];
  let after: T | undefined;
  let linksLeft: unknown;
  // Core stamps rows with its own clock; both runs must stamp the same.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
  try {
    await prisma
      .$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe("SAVEPOINT charged");
          for (const side of ["as charged", "without links"] as const) {
            if (side === "without links") {
              // First the database of such a release: History reads the
              // event's column and the link table has no trigger (slice 4).
              for (const statement of historyReadsLinkReverse(
                onSplitLayout ? "split" : "today",
              )) {
                await tx.$executeRawUnsafe(statement);
              }
              for (const on of LINK_NETWORKS) {
                await tx.$executeRawUnsafe(
                  `DELETE FROM ${network(on, "task_event_charge")}`,
                );
              }
            }
            const amount = async () =>
              survivingTaskId
                ? await tx.$queryRawUnsafe<{ amount: string | null }[]>(
                    `SELECT amount::text FROM ${shared("history")} WHERE kind::text = 'TASK' AND "entityId" = $1`,
                    survivingTaskId,
                  )
                : [];
            const before = await amount();
            core.counts = {};
            core.tx = tx;
            let answer: unknown;
            try {
              answer = await remove(tx).then(
                (value) => ({ answered: value ?? null }),
                (error) => ({ refused: refusal(error) }),
              );
            } finally {
              core.tx = undefined;
            }
            if (survivingTaskId) {
              if (side === "as charged") {
                expect(before).toHaveLength(1);
                expect(await amount()).toEqual(before);
              }
              await tx.$executeRawUnsafe(
                `UPDATE ${shared("history")} SET amount = NULL WHERE kind::text = 'TASK' AND "entityId" = $1`,
                survivingTaskId,
              );
            }
            sides.push({
              answer,
              counts: { ...core.counts },
              tables: (await digests(tx)).filter(
                ({ name }) => !LINK_TABLES.includes(name.replaceAll('"', "")),
              ),
            });
            if (side === "as charged") {
              after = await read(tx);
              // A link whose event or whose debit is gone.
              linksLeft = await Promise.all(
                LINK_NETWORKS.map(
                  async (on) =>
                    (
                      await tx.$queryRawUnsafe<{ n: number }[]>(
                        `SELECT count(*)::int AS n FROM ${network(on, "task_event_charge")} c
                         WHERE NOT EXISTS (SELECT 1 FROM ${shared("taskEvent")} e WHERE e.id = c."taskEventId")
                            OR NOT EXISTS (SELECT 1 FROM ${network(on, "Transaction")} t WHERE t.id = c."transactionId")`,
                      )
                    )[0]?.n,
                ),
              );
            }
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT charged");
          }
          throw rollback;
        },
        { timeout: CASE_TIMEOUT },
      )
      .catch((error) => {
        if (error !== rollback) throw error;
      });
  } finally {
    core.tx = undefined;
    vi.useRealTimers();
  }
  const [charged, withoutLinks] = sides;
  expect(charged, "the deletion on rows with links").toEqual(withoutLinks);
  expect(linksLeft).toEqual(LINK_NETWORKS.map(() => 0));
  return {
    answer: charged?.answer,
    counts: charged?.counts,
    after: after as T,
  };
}

/** The events and each Network's links of them, read on the deletion's transaction. */
async function chargesOn(tx: Tx, taskEventIds: string[]) {
  const links: Record<string, unknown[]> = {};
  for (const on of LINK_NETWORKS) {
    links[on] = await tx.$queryRawUnsafe(
      `SELECT "taskEventId", "transactionId" FROM ${network(on, "task_event_charge")}
       WHERE "taskEventId" = ANY($1::text[]) ORDER BY 1`,
      taskEventIds,
    );
  }
  return {
    events: await tx.$queryRawUnsafe<
      { id: string; network: string | null; transactionId: string | null }[]
    >(
      `SELECT id, network, "transactionId" FROM ${shared("taskEvent")}
       WHERE id = ANY($1::text[]) ORDER BY 1`,
      taskEventIds,
    ),
    links,
  };
}

const debitsOn = async (tx: Tx, ids: string[]) =>
  (
    await tx.$queryRawUnsafe<{ id: string }[]>(
      `SELECT id FROM ${network("mainnet", "Transaction")} WHERE id = ANY($1::text[]) ORDER BY 1`,
      ids,
    )
  ).map((row) => row.id);

const NO_LINKS = Object.fromEntries(LINK_NETWORKS.map((on) => [on, []]));
/** The Preprod twin's link, which every Mainnet deletion leaves. */
const twinKept = (twin: Awaited<ReturnType<typeof preprodTwin>>) =>
  twin ? { preprod: [twin] } : {};

describe.runIf(enabled)("Core's deletions on charges with a link", () => {
  beforeAll(async () => {
    app = createCoreApp();
    coworker = await coworkerOf(record);
    bystander = await owner(record, 0);
    unlinked = await seedChargesWithoutLinks(
      await task(record, bystander, coworker.id),
      bystander.id,
    );
    record.removals.push(unlinked.remove);
    started = new Date();
  }, SETUP_TIMEOUT);

  afterAll(async () => {
    vi.useRealTimers();
    const db = networkDb("mainnet");
    const billed = { organizationId: { in: organizationIds } };
    await prisma.task.deleteMany({ where: billed });
    await db.creditConsumption.deleteMany({ where: { transaction: billed } });
    await db.creditBucket.deleteMany({ where: billed });
    await db.transaction.deleteMany({ where: billed });
    await prisma.workspace.deleteMany({ where: billed });
    await prisma.organization.deleteMany({
      where: { id: { in: organizationIds } },
    });
    await removeMade(record);
  }, SETUP_TIMEOUT);

  it(
    "deletes the payer's account as without links: the personal Task's event and link go, an Organization Task's event, debit and link stay",
    async () => {
      const payer = await owner(record);
      const personal = await charge(await task(record, payer, coworker.id));
      const organization = await organizationTask(payer);
      const pooled = await charge(organization.taskId);
      const twin = await preprodTwin(pooled.transactionId);
      const eventIds = [personal.taskEventId, pooled.taskEventId];
      expect(await chargeLinksOf(eventIds)).toEqual({
        ...NO_LINKS,
        mainnet: [personal, pooled].sort((a, b) =>
          a.taskEventId < b.taskEventId ? -1 : 1,
        ),
      });

      const { answer, after } = await deletedTwice(
        (tx) =>
          prepareTasksForUserDeletion(payer.id, {
            $transaction: (run: (client: Tx) => Promise<unknown>) => run(tx),
          } as never),
        async (tx) => ({
          ...(await chargesOn(tx, [
            ...eventIds,
            ...(twin ? [twin.taskEventId] : []),
          ])),
          debits: await debitsOn(tx, [
            personal.transactionId,
            pooled.transactionId,
          ]),
          user: await tx.user.count({ where: { id: payer.id } }),
        }),
        organization.taskId,
      );
      expect(answer).toHaveProperty("answered");
      expect(after).toEqual({
        events: [
          {
            id: pooled.taskEventId,
            network: "mainnet",
            transactionId: null,
          },
          ...(twin
            ? [
                {
                  id: twin.taskEventId,
                  network: "preprod",
                  transactionId: null,
                },
              ]
            : []),
        ].sort((a, b) => (a.id < b.id ? -1 : 1)),
        links: { ...NO_LINKS, ...twinKept(twin), mainnet: [pooled] },
        debits: [pooled.transactionId],
        user: 0,
      });
    },
    CASE_TIMEOUT,
  );

  it(
    "deletes an Organization with its Workspace as without links: its Tasks' events and their links go",
    async () => {
      const actor = await owner(record);
      const organization = await organizationTask(actor);
      const pooled = await charge(organization.taskId, 2);
      // An Organization with a Task in flight is not deleted.
      await prisma.task.update({
        where: { id: organization.taskId },
        data: { status: "COMPLETED" },
      });
      const twin = await preprodTwin(pooled.transactionId);

      const { answer, after } = await deletedTwice(
        (tx) =>
          prepareOrganizationForDeletion(
            organization.organizationId,
            actor.id,
            {
              $transaction: (run: (client: Tx) => Promise<unknown>) => run(tx),
            } as never,
          ),
        async (tx) => ({
          ...(await chargesOn(tx, [
            pooled.taskEventId,
            ...(twin ? [twin.taskEventId] : []),
          ])),
          organization: await tx.organization.count({
            where: { id: organization.organizationId },
          }),
        }),
      );
      expect(answer).toHaveProperty("answered");
      expect(after).toEqual({
        events: twin
          ? [
              {
                id: twin.taskEventId,
                network: "preprod",
                transactionId: null,
              },
            ]
          : [],
        links: { ...NO_LINKS, ...twinKept(twin) },
        organization: 0,
      });
    },
    CASE_TIMEOUT,
  );

  it(
    "deletes a Soko Bot beside a charged Task as without links: the charge, its event and its link stay",
    async () => {
      const payer = await owner(record);
      const charged = await charge(await task(record, payer, coworker.id));
      const bot = await prisma.sokoBot.create({
        data: { userId: payer.id, workspaceId: payer.workspaceId },
        select: { id: true },
      });
      record.removals.push(() =>
        prisma.sokoBot.deleteMany({ where: { id: bot.id } }),
      );

      const { answer, after } = await deletedTwice(
        () => deleteSokoBot(bot.id).then((result) => result.outcome),
        async (tx) => ({
          ...(await chargesOn(tx, [charged.taskEventId])),
          bot: await tx.sokoBot.count({ where: { id: bot.id } }),
        }),
      );
      expect(answer).toEqual({ answered: "deleted" });
      expect(after).toEqual({
        events: [
          {
            id: charged.taskEventId,
            network: "mainnet",
            transactionId: null,
          },
        ],
        links: { ...NO_LINKS, mainnet: [charged] },
        bot: 0,
      });
    },
    CASE_TIMEOUT,
  );

  it(
    "deletes a Soko Bot that created a charged Task as without links: the bot's row is kept for the Task, and the charge, its event and its link stay",
    async () => {
      const payer = await owner(record);
      const bot = await prisma.sokoBot.create({
        data: { userId: payer.id, workspaceId: payer.workspaceId },
        select: { id: true },
      });
      record.removals.push(() =>
        prisma.sokoBot.deleteMany({ where: { id: bot.id } }),
      );
      const created = await prisma.task.create({
        data: {
          ownerId: payer.id,
          creatorSokoBotId: bot.id,
          workspaceId: payer.workspaceId,
          assigneeId: coworker.id,
          name: "Charge link deletion fixture",
          status: "RUNNING",
        },
        select: { id: true },
      });
      record.taskIds.push(created.id);
      const charged = await charge(created.id);

      const { answer, after } = await deletedTwice(
        () =>
          deleteSokoBot(bot.id).then(({ outcome, retained }) => ({
            outcome,
            tasks: retained.tasks,
          })),
        async (tx) => ({
          ...(await chargesOn(tx, [charged.taskEventId])),
          tombstone: await tx.sokoBot.count({
            where: { id: bot.id, deletedAt: { not: null } },
          }),
          task: await tx.task.count({ where: { id: created.id } }),
        }),
      );
      expect(answer).toEqual({ answered: { outcome: "tombstoned", tasks: 1 } });
      expect(after).toEqual({
        events: [
          {
            id: charged.taskEventId,
            network: "mainnet",
            transactionId: null,
          },
        ],
        links: { ...NO_LINKS, mainnet: [charged] },
        tombstone: 1,
        task: 1,
      });
    },
    CASE_TIMEOUT,
  );

  it(
    "removes a Task's events and their links with its row, and keeps the debit",
    async () => {
      const payer = await owner(record);
      const taskId = await task(record, payer, coworker.id);
      const charged = await charge(taskId);
      const twin = await preprodTwin(charged.transactionId);

      const { after } = await deletedTwice(
        (tx) => tx.task.deleteMany({ where: { id: taskId } }),
        async (tx) => ({
          ...(await chargesOn(tx, [
            charged.taskEventId,
            ...(twin ? [twin.taskEventId] : []),
          ])),
          debits: await debitsOn(tx, [charged.transactionId]),
        }),
      );
      expect(after).toEqual({
        events: twin
          ? [
              {
                id: twin.taskEventId,
                network: "preprod",
                transactionId: null,
              },
            ]
          : [],
        links: { ...NO_LINKS, ...twinKept(twin) },
        debits: [charged.transactionId],
      });
    },
    CASE_TIMEOUT,
  );

  it("leaves every charge written since the file started with its link", async () => {
    await assertCurrentChargeLinks(started, record.taskIds);
    expect(await chargeLinksOf(unlinked.eventIds)).toEqual(NO_LINKS);
  });
});
