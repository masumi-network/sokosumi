import { setHistoricalEventDebit } from "@/test/charge-link";
import "@hono/zod-openapi";

import { readFileSync } from "node:fs";
import { netTable, sharedTable } from "@sokosumi/database/sql-tables";
import { convertCreditsToCents, seoFullAuditPrice } from "@sokosumi/utils";
import { afterAll, beforeAll, expect, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import { taskCreditsCharged } from "@/lib/soko-bot/task-charges";
import { SEO_LIGHT_AUDIT_PRICE } from "@/schemas/seo-audit-price.schema";
import { activityStats } from "@/services/soko-bot-activity-stats.service";
import { onSplitLayout } from "@/test/split-layout";
import {
  createApiKey,
  createCoreApp,
  createSokoBotKey,
  ORIGIN,
} from "./core-session";
import {
  coworkerOf,
  made,
  networkDb,
  owner,
  removeMade,
  task,
} from "./preprod-task-payment";

export const postgres = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";
const instant = new Date("2026-01-03T08:00:00Z");
export const readerClock = new Date("2026-12-01T08:00:00Z");

type State =
  | "agree"
  | "old"
  | "disagree"
  | "deleted"
  | "free"
  | "historical"
  | "shared"
  | "preprod"
  | "stale";
export function readerStates() {
  const states: State[] = [
    "agree",
    "old",
    "disagree",
    "deleted",
    "free",
    "historical",
    "shared",
  ];
  if (onSplitLayout) states.push("preprod", "stale");
  return states;
}

export async function seedReaderFixture(
  record: ReturnType<typeof made>,
  large: boolean,
) {
  const account = await owner(record, 0);
  await prisma.user.update({
    where: { id: account.id },
    data: { role: "admin" },
  });
  const userKey = await createApiKey(account.id);
  const preprodKey = onSplitLayout
    ? await createApiKey(account.id, "soko_preprod_")
    : undefined;
  const coworker = await coworkerOf(record);
  const botKey = await createSokoBotKey(account.id);
  const bot = await prisma.sokoBot.findFirstOrThrow({
    where: { userId: account.id },
  });
  const tasks = new Map<string, string>();
  const main = networkDb("mainnet");
  let serial = 0;
  for (const actor of ["worker", "bot"]) {
    for (const state of readerStates()) {
      const label = actor + "-" + state;
      const taskId = await task(record, account, coworker.id);
      tasks.set(label, taskId);
      const time = new Date(+instant + ++serial * 1000);
      await prisma.task.update({
        where: { id: taskId },
        data: {
          name: label,
          createdAt: time,
          updatedAt: time,
          ...(actor === "bot" && {
            assigneeId: null,
            assigneeSokoBotId: bot.id,
          }),
        },
      });
      const network = state === "preprod" ? "preprod" : "mainnet";
      const db = networkDb(network);
      const amount = state === "disagree" ? 250 : 100;
      const column = label + "-A";
      const linked = state === "disagree" ? label + "-B" : column;
      if (state !== "free") {
        await db.transaction.create({
          data: {
            id: column,
            userId: account.id,
            amount: -convertCreditsToCents(100),
            createdAt: time,
            updatedAt: time,
          },
        });
        if (column !== linked)
          await db.transaction.create({
            data: {
              id: linked,
              userId: account.id,
              amount: -convertCreditsToCents(amount),
              createdAt: time,
              updatedAt: time,
            },
          });
        if (network === "preprod")
          await main.transaction.create({
            data: {
              id: column,
              userId: account.id,
              amount: -convertCreditsToCents(300),
              createdAt: time,
              updatedAt: time,
            },
          });
      }
      for (let i = 0; i < (state === "shared" ? 2 : 1); i++) {
        const at = new Date(+time + i);
        const event = await prisma.taskEvent.create({
          data: {
            taskId,
            comment: label + "-" + i,
            createdAt: at,
            updatedAt: at,
            coworkerId: coworker.id,
            network: state === "old" || state === "free" ? null : network,
            cents:
              state === "historical" || state === "free"
                ? null
                : convertCreditsToCents(amount),
            ...(state === "disagree" && { status: "COMPLETED" as const }),
            ...(state === "stale" && { status: "OUT_OF_CREDITS" as const }),
          },
        });
        if (["old", "historical", "disagree", "stale"].includes(state)) {
          await setHistoricalEventDebit(prisma, event.id, column);
        }
        if (state !== "old" && state !== "free") {
          await db.taskEventCharge.create({
            data: { transactionId: linked, taskEventId: event.id, network },
          });
        }
      }
      if (state === "deleted" || state === "stale") {
        await db.transaction.delete({ where: { id: linked } });
      }
      await prisma.publicShare.create({ data: { taskId, token: label } });
      if (actor === "worker") {
        const audit = await prisma.seoAudit.create({
          data: {
            workspaceId: account.workspaceId,
            name: label,
            createdById: account.id,
            createdAt: time,
            updatedAt: time,
          },
        });
        await prisma.projectSeoAnalysis.create({
          data: {
            auditId: audit.id,
            taskId,
            kind: state === "disagree" ? "audit_lite" : "audit_full",
            status: "requested",
            requestedBy: account.id,
            idempotencyKey: label,
            requestHash: label,
            createdAt: time,
            updatedAt: time,
            request: {
              price:
                state === "disagree"
                  ? SEO_LIGHT_AUDIT_PRICE
                  : seoFullAuditPrice(),
              ...(state === "disagree" && {
                lightAudit: true,
                fullAuditCost: {
                  version: 1,
                  gatewayMicroUsd: 1660001,
                  directModelMicroUsd: 0,
                  dataForSeoMicroUsd: 0,
                  otherApiMicroUsd: 0,
                },
              }),
              fullAuditBillingContext: {
                coworkerId: coworker.id,
                ownerId: account.id,
                workspaceId: account.workspaceId,
              },
            },
          },
        });
      }
    }
  }
  if (!large) {
    const agent = await main.agent.create({
      data: {
        name: "Projection fixture",
        blockchainIdentifier: "reader-" + account.id,
        isShown: true,
        uptimeCount: 0,
        uptimeCheckCount: 0,
        lastUptimeCheck: instant,
        pricing: { create: { pricingType: "FREE" } },
      },
    });
    const job = await main.job.create({
      data: {
        name: "Linked Task job",
        agentId: agent.id,
        agentJobId: account.id,
        jobType: "FREE",
        taskId: tasks.get("worker-disagree")!,
        workspaceId: account.workspaceId,
        ownerId: account.id,
        events: { create: { status: "COMPLETED" } },
      },
    });
    record.removals.push(async () => {
      await main.job.delete({ where: { id: job.id } });
      await main.agent.delete({ where: { id: agent.id } });
      await main.agentPricing.delete({ where: { id: agent.pricingId } });
    });
  }
  if (large) {
    for (let i = 0; i < 200; i++) {
      const taskId = await task(record, account, coworker.id);
      tasks.set("bulk-" + i, taskId);
      for (let j = 0; j <= i % 5; j++) {
        const at = new Date(+instant + ++serial * 1000);
        const debit = await main.transaction.create({
          data: {
            amount: -convertCreditsToCents(1),
            userId: account.id,
            createdAt: at,
            updatedAt: at,
          },
        });
        const event = await prisma.taskEvent.create({
          data: {
            taskId,
            network: "mainnet",
            createdAt: at,
            updatedAt: at,
          },
        });
        await main.taskEventCharge.create({
          data: {
            taskEventId: event.id,
            network: "mainnet",
            transactionId: debit.id,
          },
        });
      }
    }
  }
  return {
    tasks: Object.fromEntries(tasks),
    account,
    bot: { id: bot.id },
    coworker,
    userKey,
    preprodKey,
    botKey,
  };
}

type Seed = Awaited<ReturnType<typeof seedReaderFixture>>;

function openReaders(seed: Seed) {
  const { userKey } = seed;
  const app = createCoreApp();
  async function request(
    path: string,
    key: string | undefined = userKey,
    patch?: object,
  ) {
    const res = await app.request(ORIGIN + "/v1" + path, {
      method: patch ? "PATCH" : "GET",
      headers: {
        origin: ORIGIN,
        ...(key && { authorization: "Bearer " + key }),
        ...(patch && { "content-type": "application/json" }),
      },
      ...(patch && { body: JSON.stringify(patch) }),
    });
    expect(res.status, path).toBe(200);
    return res.text();
  }
  return { ...seed, tasks: new Map(Object.entries(seed.tasks)), request };
}

type World = ReturnType<typeof openReaders>;
export function readerFixture(large = false) {
  let world: World;
  let record: ReturnType<typeof made>;
  beforeAll(async () => {
    const saved = process.env.READER_FIXTURE_FILE;
    if (saved) {
      // Both releases read fresh database copies with the very same fixture rows and keys.
      world = openReaders(JSON.parse(readFileSync(saved, "utf8")) as Seed);
    } else {
      record = made();
      world = openReaders(await seedReaderFixture(record, large));
    }
    if (large) {
      await prisma.apikey.updateMany({
        where: { referenceId: world.account.id },
        data: { rateLimitMax: 1000 },
      });
      // Lists, billing and activity include every Task. Compare these on the cohort
      // whose column and link agree, including deleted debits and uncharged events.
      const ids = [...world.tasks]
        .filter(([name]) =>
          ["old", "disagree", "stale"].some((state) =>
            name.endsWith("-" + state),
          ),
        )
        .map(([, id]) => id);
      await prisma.projectSeoAnalysis.deleteMany({
        where: { taskId: { in: ids } },
      });
      await prisma.task.deleteMany({ where: { id: { in: ids } } });
    }
    // Collect statistics after seeding and pruning, before any reader can plan against this fixture.
    await prisma.$executeRaw`ANALYZE
      ${sharedTable("workspace")}, ${sharedTable("organization")},
      ${sharedTable("project_seo_analysis")}, ${sharedTable("seo_audit")},
      ${sharedTable("project")}, ${sharedTable("task")}, ${sharedTable("taskEvent")},
      ${netTable("mainnet", "task_event_charge")}, ${netTable("mainnet", "Transaction")},
      ${sharedTable("seo_connection")}, ${sharedTable("project_seo_observation")}`;
  }, 120_000);
  afterAll(async () => {
    if (record) await removeMade(record);
  }, 120_000);
  return () => world;
}

export function readers(w: World, state: State) {
  const taskId = w.tasks.get("worker-" + state)!;
  const label = "worker-" + state;
  return {
    detail: () => w.request("/tasks/" + taskId),
    events: () => w.request("/tasks/" + taskId + "/events"),
    patch: () =>
      w.request("/tasks/" + taskId, w.userKey, { dueOn: "2026-12-11" }),
    list: () => w.request("/tasks"),
    worker: () => w.request("/coworkers/me/events?limit=100", w.coworker.token),
    bot: () => w.request("/soko-bots/me/events?limit=100", w.botKey),
    share: () => w.request("/share/" + label),
    ledger: () => w.request("/transactions?scope=workspace&taskId=" + taskId),
    csv: () =>
      w.request("/transactions/export?scope=workspace&taskId=" + taskId),
    billing: () => w.request("/admin/seo-alerts?period=all&view=billing"),
    alerts: () => w.request("/admin/seo-alerts?period=all"),
    taskCredits: async () =>
      JSON.stringify([...(await taskCreditsCharged([taskId])).values()]),
    activity: async () =>
      JSON.stringify(
        await activityStats(
          {
            id: w.bot.id,
            workspaceId: w.account.workspaceId,
            userId: w.account.id,
          },
          instant,
          readerClock,
        ),
      ),
  };
}

export function comparedStates() {
  return readerStates().filter(
    (s) => s !== "old" && s !== "disagree" && s !== "stale",
  );
}

export function useReaderClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(readerClock);
}
