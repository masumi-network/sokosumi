import { randomUUID } from "node:crypto";
import { convertCreditsToCents } from "@sokosumi/utils";
import type { Pool } from "pg";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import * as env from "@/config/env";
import { errorHandler } from "@/helpers/error-handler";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
import { createNetworkScope, type NetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";
import { roundCredits, taskCreditsCharged } from "@/lib/soko-bot/task-charges";
import mountAction from "@/routes/v1/admin/soko-bots/[sokoBotId]/actions/post";
import mountDetail from "@/routes/v1/admin/soko-bots/[sokoBotId]/get";
import mountUsage, { mountById } from "@/routes/v1/soko-bots/me/usage/get";
import { linkFixtureEvents, setHistoricalEventDebit } from "@/test/charge-link";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { observing } from "@/test/spend-comparison";
import { onSplitLayout } from "@/test/split-layout";
import type { Sent } from "@/test/statement-log";
import {
  createFixtureDelegation,
  setHistoricalDelegationJob,
} from "@/test-fixtures/delegation-job-writes";
import { activityStats } from "./soko-bot-activity-stats.service";
import { sokoBotUsageTotals } from "./soko-bot-usage.service";

const useHistoricalColumn = await vi.hoisted(async () => {
  const { copyHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  const { useDelegationTestCopy } = await import(
    "@/test-fixtures/delegation-job-history"
  );
  return useDelegationTestCopy((source) =>
    copyHistoricalTaskEventDatabase(source, "task_event_pick_test"),
  );
});

vi.mock("@vercel/functions", async (original) => {
  const actual = await original<typeof import("@vercel/functions")>();
  const { observePool } = await import("@/test/spend-comparison");
  return {
    ...actual,
    attachDatabasePool(pool: Pool) {
      observePool(pool);
      actual.attachDatabasePool(pool);
    },
  };
});

vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    process.env.NETWORK_PREPROD_ENABLED = "true";
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const inspectStatements = networkStatementInspector();
async function inspectQueries(log: readonly Sent[]) {
  const values = log.flatMap((row) => row.values).flat(Infinity);
  expect(values).not.toContain(PREPROD_PAUSE_KEY);
  expect(values).not.toContain(PREPROD_GENERATION_KEY);
  await inspectStatements(
    {
      texts: log.map((row) => row.text),
      statements: log.map((row) => row.values),
      clients: log.map((row) => row.connection),
    },
    "mainnet",
  );
}
const since = new Date("2000-01-01");
const until = new Date("2099-01-01");

async function moneyFixture() {
  const userId = randomUUID();
  const otherId = randomUUID();
  const workspaceId = randomUUID();
  const main = createNetworkScope("mainnet").networkDb;
  const agents: { db: NetworkDb; id: string; pricingId: string }[] = [];
  const owners = { in: [userId, otherId] };
  const dbs = [main];
  onTestFinished(async () => {
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.sokoBot.deleteMany({ where: { workspaceId } });
    for (const db of dbs) {
      await db.job.deleteMany({ where: { workspaceId } });
      await db.sokoBotUsage.deleteMany({ where: { userId } });
      await db.creditBucket.deleteMany({ where: { userId } });
      await db.transaction.deleteMany({ where: { userId } });
    }
    for (const { db, id, pricingId } of agents) {
      await db.agent.delete({ where: { id } });
      await db.agentPricing.delete({ where: { id: pricingId } });
    }
    await prisma.coworker.deleteMany({ where: { slug: userId } });
    await prisma.vendor.deleteMany({ where: { slug: userId } });
    await prisma.organization.deleteMany({ where: { slug: userId } });
    await prisma.user.deleteMany({ where: { id: owners } });
    vi.restoreAllMocks();
  });
  await prisma.user.createMany({
    data: [userId, otherId].map((id) => ({
      id,
      name: id,
      email: id + "@example.test",
      createdAt: new Date(),
      updatedAt: new Date(),
      emailVerified: true,
    })),
  });
  const org = await prisma.organization.create({
    data: {
      name: "Reader fixture",
      slug: userId,
      workspace: { create: { id: workspaceId } },
      members: { create: { userId, role: "owner" } },
    },
  });
  const worker = await prisma.coworker.create({
    data: {
      name: "Reader",
      slug: userId,
      vendor: { create: { name: "Reader", slug: userId } },
    },
  });
  const bot = await prisma.sokoBot.create({ data: { workspaceId, userId } });
  const turn = await prisma.sokoBotTurn.create({
    data: {
      sokoBotId: bot.id,
      workspaceId,
      source: "CHAT",
      status: "COMPLETED",
      clientTurnId: randomUUID(),
      userMessage: "test",
      capabilityNames: [],
      deadlineAt: new Date(),
    },
  });
  const task = (ownerId: string, assigneeId: string | null) =>
    prisma.task.create({
      data: { workspaceId, ownerId, assigneeId, name: "Reader task" },
    });
  const assigned = await task(userId, worker.id);
  const unassigned = await task(userId, null);
  const other = await task(otherId, worker.id);
  const transaction = (db: NetworkDb, credits: number, id?: string) =>
    db.transaction.create({
      data: {
        ...(id && { id }),
        userId,
        amount: convertCreditsToCents(credits),
      },
    });
  const event = async (
    taskId: string,
    transactionId: string | null,
    network: "mainnet" | "preprod" | null,
    createdAt?: Date,
  ) => {
    const row = await prisma.taskEvent.create({
      data: {
        taskId,
        network: transactionId ? (network ?? "mainnet") : network,
        ...(createdAt && { createdAt }),
      },
    });
    if (transactionId !== null) {
      if (network === "preprod") {
        await createNetworkScope("preprod").networkDb.taskEventCharge.create({
          data: { taskEventId: row.id, network, transactionId },
        });
      } else {
        await linkFixtureEvents(prisma, [[row.id, transactionId]]);
      }
    }
    return row;
  };
  await event(assigned.id, (await transaction(main, -3)).id, null);
  await event(assigned.id, (await transaction(main, 4)).id, "mainnet");
  await event(assigned.id, null, null);
  await event(unassigned.id, (await transaction(main, -2)).id, "mainnet");
  await event(other.id, (await transaction(main, -11)).id, "mainnet");

  async function job(
    db: NetworkDb,
    credits: number,
    refund: number,
    id?: string,
  ) {
    let agent = agents.find((entry) => entry.db === db);
    if (!agent) {
      const created = await db.agent.create({
        data: {
          name: "Reader agent",
          isShown: false,
          blockchainIdentifier: randomUUID(),
          lastUptimeCheck: new Date(),
          uptimeCount: 1,
          uptimeCheckCount: 1,
          pricing: { create: { pricingType: "FREE" } },
        },
      });
      agent = { db, id: created.id, pricingId: created.pricingId };
      agents.push(agent);
    }
    const now = new Date();
    return db.job.create({
      data: {
        ...(id && { id }),
        workspaceId,
        ownerId: userId,
        agentId: agent.id,
        agentJobId: randomUUID(),
        jobType: "PAID",
        blockchainIdentifier: randomUUID(),
        sellerVkey: "seller",
        identifierFromPurchaser: "buyer",
        payByTime: now,
        submitResultTime: now,
        unlockTime: now,
        externalDisputeUnlockTime: now,
        transactionId: (await transaction(db, -credits)).id,
        refundedTransactionId: refund
          ? (await transaction(db, refund)).id
          : null,
      },
    });
  }
  const refundPart = (jobId: string) =>
    main.transaction.create({
      data: {
        userId,
        amount: convertCreditsToCents(2),
        sourceCreditBucket: {
          create: {
            userId,
            referenceType: "REFUND",
            referenceId: jobId + "#pool",
            amount: convertCreditsToCents(2),
          },
        },
      },
    });
  const legacyJob = await job(main, 10, 3);
  await refundPart(legacyJob.id);
  const paid = await job(main, 6, 0);
  const jobReceipt = async (
    jobId: string,
    network: "mainnet" | "preprod" | null,
    action = "hire_agent",
  ) => {
    const row = await createFixtureDelegation(
      {
        turnId: turn.id,
        toolCallId: randomUUID(),
        kind: "JOB",
        action,
        network,
      },
      network === "mainnet" ? jobId : undefined,
    );
    return row;
  };
  await jobReceipt(legacyJob.id, null);
  await jobReceipt(legacyJob.id, "mainnet");
  await jobReceipt(paid.id, "mainnet");
  await jobReceipt(paid.id, "mainnet", "read_job");
  const taskReceipt = (taskId: string, action: string) =>
    prisma.sokoBotDelegation.create({
      data: {
        turnId: turn.id,
        toolCallId: randomUUID(),
        kind: "TASK",
        action,
        taskId,
        network: "mainnet",
      },
    });
  const receipt = await taskReceipt(assigned.id, "create_task");
  await taskReceipt(unassigned.id, "assign_task");
  await taskReceipt(unassigned.id, "create_task");
  await taskReceipt(other.id, "read_task");
  await main.sokoBotUsage.create({
    data: {
      sokoBotId: bot.id,
      userId,
      idempotencyKey: "usage",
      transactionId: (await transaction(main, -7)).id,
      cents: convertCreditsToCents(7),
    },
  });

  return {
    bot: { id: bot.id, workspaceId, userId },
    orgId: org.id,
    assigned,
    unassigned,
    task,
    main,
    job,
    jobReceipt,
    refundPart,
    event,
    transaction,
    taskReceipt,
    receipt,
    dbs,
  };
}

describe.skipIf(!enabled)("Mainnet Soko Bot money readers", () => {
  it("excludes zero debits and the end of the activity window", async () => {
    const f = await moneyFixture();
    const zero = await f.task(f.bot.userId, null);
    const start = new Date("1980-01-01");
    const end = new Date("1981-01-01");
    for (const [taskId, amount, createdAt] of [
      [zero.id, 0, start],
      [f.assigned.id, -4, end],
    ] as const) {
      const debit = await f.transaction(f.main, amount);
      await f.event(taskId, debit.id, "mainnet", createdAt);
    }
    // A charge from before the link: its column alone is no charge.
    const unlinked = await f.transaction(f.main, -5);
    const old = await prisma.taskEvent.create({
      data: { taskId: zero.id, createdAt: start },
    });
    await setHistoricalEventDebit(prisma, old.id, unlinked.id);
    expect(await taskCreditsCharged([zero.id])).toEqual(new Map());
    expect((await activityStats(f.bot, start, end)).coworkerCredits).toEqual(
      [],
    );
  });

  it.skipIf(!onSplitLayout).each([
    [1.235, 0.005, 0.005],
    [0.005, 0.005, 1.235],
  ])(
    "rounds the exact Task total with debits inserted as %s, %s, %s",
    async (...amounts) => {
      const f = await moneyFixture();
      const task = await f.task(f.bot.userId, f.assigned.assigneeId);
      const start = new Date("1990-01-01");
      const end = new Date("1991-01-01");
      for (const amount of amounts) {
        const debit = await f.transaction(f.main, -amount);
        await f.event(task.id, debit.id, "mainnet", start);
      }
      const charged = await taskCreditsCharged([task.id]);
      expect(charged.get(task.id)).toBe(1.245);
      expect(roundCredits(charged.get(task.id)!)).toBe(1.25);
      expect((await activityStats(f.bot, start, end)).coworkerCredits).toEqual([
        { name: "Reader", credits: 1.25 },
      ]);

      // A second half-hundredth comes from subtracting a linked refund.
      const job = await f.job(f.main, 10, 8.755);
      await f.jobReceipt(job.id, "mainnet");
      expect(await sokoBotUsageTotals(f.bot.id)).toMatchObject({
        delegatedCredits: 17.25,
        totalCredits: 24.25,
      });
      await f.taskReceipt(task.id, "create_task");
      expect(await sokoBotUsageTotals(f.bot.id)).toMatchObject({
        delegatedCredits: 18.49,
        totalCredits: 25.49,
      });
    },
  );

  it("counts each linked hire's net debit and refund parts from the same Job", async () => {
    const f = await moneyFixture();
    const a = await f.job(f.main, 11, 0);
    const b = await f.job(f.main, 9, 3);
    await f.refundPart(b.id);
    const spent = async () =>
      (await sokoBotUsageTotals(f.bot.id)).delegatedCredits;
    const baseline = await spent();
    const row = await f.jobReceipt(a.id, "mainnet");
    await useHistoricalColumn!();
    await setHistoricalDelegationJob(row.id, a.id);
    const key = {
      delegationId_network: { delegationId: row.id, network: "mainnet" },
    };
    await f.main.sokoBotDelegationJob.update({
      where: key,
      data: { jobId: b.id },
    });
    expect(await spent()).toBe(baseline + 4);
    await setHistoricalDelegationJob(row.id, null);
    expect(await spent()).toBe(baseline + 4);
    await f.jobReceipt(b.id, "mainnet");
    expect(await spent()).toBe(baseline + 8);
    await f.main.job.delete({ where: { id: b.id } });
    expect(await spent()).toBe(baseline);
  });
  it("qualifies money reads and isolates equal IDs on the split layout", async () => {
    const f = await moneyFixture();
    const { bot, main, assigned, unassigned } = f;
    const ids = [assigned.id, unassigned.id];
    const read = async (excludedRefund?: string) => {
      const usage = await observing(() => sokoBotUsageTotals(bot.id));
      expect(usage.outcome).toMatchObject({
        delegatedCredits: 16,
        credits: 7,
        totalCredits: 23,
      });
      await inspectQueries(usage.log);
      if (excludedRefund)
        expect(usage.log.flatMap((row) => row.values)).not.toContain(
          excludedRefund + "#",
        );
      const tasks = await observing(() => taskCreditsCharged(ids));
      expect(tasks.outcome).toEqual(
        new Map([
          [assigned.id, 3],
          [unassigned.id, 2],
        ]),
      );
      await inspectQueries(tasks.log);
      const stats = await observing(() => activityStats(bot, since, until));
      expect(stats.outcome).toMatchObject({
        botCredits: 7,
        coworkerCredits: [
          { name: "Reader", credits: 3 },
          { name: "Unassigned", credits: 2 },
        ],
      });
      await inspectQueries(stats.log);
      return {
        usage: usage.outcome,
        tasks: tasks.outcome,
        stats: stats.outcome,
      };
    };
    const clean = await read();
    expect(await taskCreditsCharged([assigned.id])).toEqual(
      new Map([[assigned.id, 3]]),
    );
    const empty = await observing(() => sokoBotUsageTotals(randomUUID()));
    expect(empty.outcome).toMatchObject({ delegatedCredits: 0 });
    await inspectQueries(empty.log);
    for (const [scope, start, end] of [
      [{ ...bot, workspaceId: randomUUID() }, since, until],
      [bot, new Date("1990-01-01"), since],
      [bot, until, new Date("2100-01-01")],
    ] as const) {
      expect((await activityStats(scope, start, end)).coworkerCredits).toEqual(
        [],
      );
    }
    if (onSplitLayout) {
      const collisionJob = await f.job(main, 10, 0);
      const collisionDebit = await f.transaction(main, -3);
      vi.spyOn(env, "getEnv").mockReturnValue({
        ...env.getEnv(),
        NETWORK_PREPROD_ENABLED: true,
      });
      const preprod = createNetworkScope("preprod").networkDb;
      f.dbs.push(preprod);
      await f.job(preprod, 1, 0, collisionJob.id);
      const mainFree = await f.job(main, 0, 0);
      const mainZero = await f.transaction(main, 0);
      await f.job(preprod, 19, 0, mainFree.id);
      await f.transaction(preprod, -17, mainZero.id);
      await f.jobReceipt(mainFree.id, "mainnet");
      await f.event(assigned.id, mainZero.id, "mainnet");
      await f.transaction(preprod, 0, collisionDebit.id);
      await f.jobReceipt(collisionJob.id, "preprod");
      await f.event(assigned.id, collisionDebit.id, "preprod");
      await prisma.sokoBotDelegation.update({
        where: { id: f.receipt.id },
        data: { network: "preprod" },
      });
      expect(await read()).toEqual(clean);

      const refunded = await f.job(main, 10, 3);
      await f.refundPart(refunded.id);
      await f.jobReceipt(refunded.id, "preprod");
      expect(await read(refunded.id)).toEqual(clean);
    }

    const app = createNestedOpenAPIHono().onError(errorHandler);
    app.use("*", async (c, next) => {
      c.set("requestId", randomUUID());
      c.set("authContext", {
        actor: "user",
        userId: bot.userId,
        role: "admin",
        organizationId: f.orgId,
      });
      c.set("workspaceContext", {
        workspaceId: bot.workspaceId,
        organizationId: f.orgId,
        userId: null,
      });
      await next();
    });
    const userRoutes = createNestedOpenAPIHono();
    mountUsage(userRoutes);
    mountById(userRoutes);
    app.route("/v1/soko-bots", userRoutes);
    const adminRoutes = createNestedOpenAPIHono();
    mountDetail(adminRoutes);
    mountAction(adminRoutes);
    app.route("/v1/admin/soko-bots", adminRoutes);
    for (const path of [
      "/v1/soko-bots/me/usage",
      `/v1/soko-bots/${bot.id}/usage`,
      `/v1/admin/soko-bots/${bot.id}`,
      `/v1/admin/soko-bots/${bot.id}/actions`,
    ]) {
      const response = await app.request(
        path,
        path.endsWith("/actions")
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                operationId: bot.id,
                action: "PAUSE",
                reason: "reader fixture",
              }),
            }
          : undefined,
      );
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      expect(path.endsWith("/usage") ? body.data : body.data.usage).toEqual(
        clean.usage,
      );
    }
  }, 60_000);
});
