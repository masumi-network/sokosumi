import "@hono/zod-openapi";
import type { Client, Pool } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  await useHistoricalTaskEventDatabase();
});

import {
  backfillDatabase,
  readChargeBackfill,
  setHistoricalEventDebit,
} from "@/test/charge-link";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const { pools, publish, webhook } = vi.hoisted(() => ({
  pools: [] as Pool[],
  publish: vi.fn(),
  webhook: vi.fn(),
}));
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool(pool: Pool) {
    pools.push(pool);
  },
  waitUntil: vi.fn(),
}));
vi.mock("@/lib/ably/client", async () => ({
  ...(await import("@/test/ably-client")).fakeAblyClientModule(),
  getRestClient: () => ({ channels: { get: () => ({ publish }) } }),
}));
vi.mock("@/clients/webhook.client", () => ({
  webhookClient: { callWebhook: webhook },
}));

async function seedReaders(db: Client, tied: boolean) {
  const {
    createApiKey,
    createCoworkerKey,
    createPasswordUser,
    createSokoBotKey,
    createCoreApp,
    ORIGIN,
  } = await import("@/test-fixtures/core-session");
  const { createPersonalWorkspace } = await import(
    "@/helpers/personal-workspace"
  );
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { default: prisma } = await import("@/lib/db/prisma");
  const { convertCreditsToCents } = await import("@sokosumi/utils");
  const { PrismaRaw } = await import("@sokosumi/database/client");
  const { seoBillingCtes } = await import("@/helpers/admin-seo-billing");
  const { taskCreditsCharged } = await import("@/lib/soko-bot/task-charges");
  const { activityStats } = await import(
    "@/services/soko-bot-activity-stats.service"
  );
  const { publishTaskEventData } = await import("@/lib/ably/publish");
  const app = createCoreApp();
  const user = await createPasswordUser("Tag reader", "admin");
  const workspace = await createPersonalWorkspace(user.id);
  const userKey = await createApiKey(user.id);
  const coworker = await createCoworkerKey();
  const worker = await prisma.coworker.findFirstOrThrow({
    where: { vendorId: coworker.vendorId },
  });
  await prisma.coworker.update({
    where: { id: worker.id },
    data: { isWhitelisted: true, capabilities: ["tasks"] },
  });
  const botKey = await createSokoBotKey(user.id);
  const bot = await prisma.sokoBot.findFirstOrThrow({
    where: { userId: user.id },
  });
  const tasks: string[] = [],
    events: string[] = [],
    debits: string[] = [];
  for (const assignment of [
    { assigneeId: worker.id },
    { assigneeSokoBotId: bot.id },
  ]) {
    const task = await prisma.task.create({
      data: {
        ...assignment,
        ownerId: user.id,
        creatorUserId: user.id,
        workspaceId: workspace.id,
        name: "Reader charge",
        visibility: "PUBLIC",
        status: "RUNNING",
      },
    });
    const cents = convertCreditsToCents(2);
    const tx = await createNetworkScope("mainnet").networkDb.transaction.create(
      { data: { amount: -cents, userId: user.id } },
    );
    const event = await prisma.taskEvent.create({
      data: {
        taskId: task.id,
        network: tasks.length ? "mainnet" : null,
        comment: "Historical charge",
        status: "COMPLETED",
        coworkerId: worker.id,
        cents,
      },
    });
    await setHistoricalEventDebit(prisma, event.id, tx.id);
    if (!tasks.length) {
      // The public share and Task detail also expose milestones with equal timestamps.
      await prisma.taskEvent.create({
        data: {
          taskId: task.id,
          createdAt: tied
            ? event.createdAt
            : new Date(event.createdAt.getTime() + 1),
          status: "RUNNING",
          comment: "Second milestone",
        },
      });
    }
    if (tasks.length) {
      // A charge by the current release beside the older untagged charge.
      const schema = testSchemaNames().DATABASE_SCHEMA_MAINNET;
      await db.query(
        `INSERT INTO "${schema}".task_event_charge VALUES ($1,'mainnet',$2)`,
        [event.id, tx.id],
      );
    }
    tasks.push(task.id);
    events.push(event.id);
    debits.push(tx.id);
  }
  const token = uuidv7();
  await prisma.publicShare.create({ data: { taskId: tasks[0], token } });
  const request = async (path: string, key?: string) => {
    const response = await app.request(ORIGIN + "/v1" + path, {
      headers: {
        origin: ORIGIN,
        ...(key && { authorization: "Bearer " + key }),
      },
    });
    const body = await response.text();
    expect(response.status, path).toBe(200);
    return body;
  };
  const windowEnd = new Date(Date.now() + 1000);
  return {
    events,
    /** `backfilled`: whether the column-only charge has its link yet. */
    async read(backfilled: boolean) {
      publish.mockClear();
      webhook.mockClear();
      const answers: Record<string, string> = {};
      for (const [label, path, key, contains] of [
        ["task", "/tasks/" + tasks[0], userKey, tasks[0]],
        ["events", "/tasks/" + tasks[0] + "/events", coworker.token, events[0]],
        ["coworker", "/coworkers/me/events", coworker.token, events[0]],
        ["bot", "/soko-bots/me/events", botKey, events[1]],
        ["share", "/share/" + token, undefined, "Historical charge"],
        ["ledger", "/transactions?types=task", userKey, debits[0]],
        ["history", "/history", userKey, tasks[0]],
      ] as const) {
        answers[label] = await request(path, key);
        // The ledger reads a Task debit through its link: before the backfill
        // the column-only charge is not in it, and the linked one is.
        if (label === "ledger" && !backfilled) {
          expect(answers[label], label).not.toContain(debits[0]);
          expect(answers[label], label).toContain(debits[1]);
        } else expect(answers[label], label).toContain(contains);
      }
      const totals = await taskCreditsCharged(tasks);
      expect(tasks.map((id) => totals.get(id))).toEqual(
        backfilled ? [2, 2] : [undefined, 2],
      );
      answers.charges = JSON.stringify(tasks.map((id) => totals.get(id)));
      answers.stats = JSON.stringify(
        await activityStats(bot, new Date(0), windowEnd),
      );
      const billing = await prisma.$queryRaw<
        { charged: string }[]
      >(PrismaRaw.sql`WITH progress AS (
      SELECT 'run'::text AS run,'COMPLETED'::text AS task_status,false AS needs_credits,false AS retrying,false AS price_pending,
      '{}'::jsonb AS request,${tasks[0]}::text AS "taskId",${worker.id}::text AS approved_worker,true AS metered
    ), ${seoBillingCtes()} SELECT charged_credits::text AS charged FROM billing_summary`);
      expect(Number(billing[0]?.charged)).toBe(backfilled ? 2 : 0);
      answers.seo = JSON.stringify(billing);
      await publishTaskEventData({
        userId: user.id,
        taskId: tasks[0],
        eventType: "task_event",
      });
      expect(publish.mock.calls).toEqual([
        ["task_event", { taskId: tasks[0], eventType: "task_event" }],
      ]);
      expect(webhook).not.toHaveBeenCalled();
      answers.realtime = JSON.stringify(publish.mock.calls);
      answers.webhook = JSON.stringify(webhook.mock.calls);
      return answers;
    },
  };
}

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "Mainnet answers for historical charges",
  () => {
    let copy: Awaited<ReturnType<typeof backfillDatabase>>, db: Client;
    beforeAll(async () => {
      copy = await backfillDatabase();
      vi.stubEnv("DATABASE_URL", copy.url);
      vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
      db = await copy.connect();
    }, 120000);
    afterAll(async () => {
      await Promise.all([db?.end(), ...pools.map((p) => p.end())]);
      vi.useRealTimers();
      vi.unstubAllEnvs();
      await copy?.drop();
    }, 60000);
    describe.each([false, true])("same timestamp = %s", (tied) => {
      let world: Awaited<ReturnType<typeof seedReaders>>;
      beforeAll(async () => {
        world = await seedReaders(db, tied);
      }, 120000);
      afterAll(() => vi.useRealTimers());
      it("returns equal response bytes and publishes the same payload after tagging and linking", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
        const before = await world.read(false);
        const {
          DATABASE_SCHEMA_SHARED: shared,
          DATABASE_SCHEMA_MAINNET: main,
        } = testSchemaNames();
        if (onSplitLayout) {
          await db.query(
            `UPDATE "${shared}"."taskEvent" SET network='mainnet' WHERE id=$1`,
            [world.events[0]],
          );
          await db.query(
            `INSERT INTO "${main}".task_event_charge SELECT id,network,"transactionId" FROM "${shared}"."taskEvent" WHERE id=$1`,
            [world.events[0]],
          );
        } else await db.query(await readChargeBackfill());
        expect(
          (
            await db.query(
              `SELECT count(*)::int AS linked FROM "${main}".task_event_charge WHERE "taskEventId"=ANY($1)`,
              [world.events],
            )
          ).rows[0].linked,
        ).toBe(world.events.length);
        const after = await world.read(true);
        if (!tied) {
          // Every answer that shows the column-only charge changes with its
          // link; the ones that never show it stay equal bytes.
          const unchanged = ["bot", "history", "realtime", "webhook"] as const;
          const pick = (answers: typeof before) =>
            Object.fromEntries(unchanged.map((key) => [key, answers[key]]));
          expect(pick(after)).toEqual(pick(before));
          return;
        }
        // Ties are unordered on origin/main. Production held no such pair on
        // the 2026-11-30 fork; the migration preflight gates on that count.
        for (const answers of [before, after]) {
          for (const events of [
            JSON.parse(answers.task).data.events,
            JSON.parse(answers.share).data.task.events,
          ]) {
            expect(
              events.map((event: { comment: string }) => event.comment).sort(),
            ).toEqual(["Historical charge", "Second milestone"]);
          }
        }
      }, 60000);
    });
  },
);
