/**
 * The owner's daily credit limit on a real PostgreSQL: what counts as spent,
 * where the limit and the 24-hour window end, and two Serializable spends on
 * separate connections. The x402 caller's use of it is in
 * `services/soko-bot-runtime/x402-calls.postgres.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@sokosumi/database";
import { convertCreditsToCents } from "@sokosumi/utils";
import { afterAll, describe, expect, it } from "vitest";

import { linkTaskEventCharge } from "@/helpers/task-event-charge";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  botCreditsSpentSince,
  botRefusingTaskCharge,
  DAILY_CREDIT_CAP_WINDOW_MS,
  dailyCreditCapRefusal,
  dailyCreditCapRefusalNow,
  dailyCreditCentsLeft,
  requireTaskDailyCredits,
} from "@/lib/soko-bot/daily-credit-cap";
import { backendPid } from "@/test/lock-wait";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const scope = createNetworkScope("mainnet");
const credits = convertCreditsToCents;

const userIds: string[] = [];
const workspaceIds: string[] = [];
const botIds: string[] = [];
const agentIds: string[] = [];
const vendorIds: string[] = [];

async function createBot(dailyCreditCap: number | null) {
  const userId = randomUUID();
  await prisma.user.create({
    data: {
      id: userId,
      name: "Daily cap fixture",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  userIds.push(userId);
  const workspace = await prisma.workspace.create({ data: { userId } });
  workspaceIds.push(workspace.id);
  const bot = await prisma.sokoBot.create({
    data: { userId, workspaceId: workspace.id, dailyCreditCap },
  });
  botIds.push(bot.id);
  return { id: bot.id, workspaceId: workspace.id, userId };
}

type Bot = Awaited<ReturnType<typeof createBot>>;

/** A model-use charge and its debit, in the given transaction or client. */
async function addUsage(
  bot: Bot,
  cents: bigint,
  createdAt = new Date(),
  db: Pick<
    typeof scope.networkDb,
    "sokoBotUsage" | "transaction"
  > = scope.networkDb,
) {
  const debit = await db.transaction.create({
    data: { amount: -cents, userId: bot.userId },
  });
  await db.sokoBotUsage.create({
    data: {
      createdAt,
      cents,
      idempotencyKey: randomUUID(),
      sokoBotId: bot.id,
      transactionId: debit.id,
    },
  });
}

async function createAgent() {
  const agent = await scope.networkDb.agent.create({
    data: {
      blockchainIdentifier: randomUUID(),
      name: "Daily cap fixture",
      isShown: true,
      lastUptimeCheck: new Date(),
      uptimeCount: 1,
      uptimeCheckCount: 1,
      pricing: { create: { pricingType: "UNKNOWN" } },
    },
  });
  agentIds.push(agent.id);
  return agent.id;
}

/** A Job the bot created, with a transaction of `amount` (a debit is < 0). */
async function addJob(
  bot: Bot,
  amount: bigint,
  options: {
    createdAt?: Date;
    refunded?: boolean;
    /** A Coworker's hire on this Task instead of the bot's own. */
    hire?: { taskId: string; coworkerId: string };
  } = {},
) {
  const transaction = await scope.networkDb.transaction.create({
    data: { amount, userId: bot.userId },
  });
  const refund = options.refunded
    ? await scope.networkDb.transaction.create({
        data: { amount: -amount, userId: bot.userId },
      })
    : null;
  await scope.networkDb.job.create({
    data: {
      createdAt: options.createdAt ?? new Date(),
      agentId: await createAgent(),
      agentJobId: randomUUID(),
      jobType: "PAID",
      blockchainIdentifier: randomUUID(),
      identifierFromPurchaser: "aabbccddeeff00",
      sellerVkey: "cd".repeat(28),
      payByTime: new Date(),
      submitResultTime: new Date(),
      unlockTime: new Date(),
      externalDisputeUnlockTime: new Date(),
      workspaceId: bot.workspaceId,
      ...(options.hire
        ? {
            creatorCoworkerId: options.hire.coworkerId,
            taskId: options.hire.taskId,
          }
        : { creatorSokoBotId: bot.id }),
      transactionId: transaction.id,
      refundedTransactionId: refund?.id ?? null,
    },
  });
}

/** A Task event of the bot that charged `amount`, linked to its debit. */
async function addTaskCharge(
  bot: Bot,
  amount: bigint,
  options: { createdAt?: Date; refunded?: "x402" | "masumi" } = {},
) {
  const task = await prisma.task.create({
    data: {
      ownerId: bot.userId,
      creatorUserId: bot.userId,
      workspaceId: bot.workspaceId,
      assigneeSokoBotId: bot.id,
      name: "Daily cap fixture",
      status: "RUNNING",
    },
  });
  const event = await prisma.taskEvent.create({
    data: {
      taskId: task.id,
      sokoBotId: bot.id,
      cents: -amount,
      network: "mainnet",
      createdAt: options.createdAt ?? new Date(),
    },
  });
  const debit = await scope.networkDb.transaction.create({
    data: { amount, userId: bot.userId },
  });
  await linkTaskEventCharge({
    scope,
    tx: prisma,
    taskEventId: event.id,
    transactionId: debit.id,
  });
  if (!options.refunded) return;
  const refund = await scope.networkDb.transaction.create({
    data: { amount: -amount, userId: bot.userId },
  });
  const charge = {
    taskEventId: event.id,
    transactionId: debit.id,
    refundTransactionId: refund.id,
  };
  if (options.refunded === "masumi") {
    await scope.networkDb.taskPaymentClaim.create({
      data: {
        ...charge,
        network: "Mainnet",
        blockchainIdentifier: randomUUID(),
        purchasePayload: {},
        status: "REFUNDED",
      },
    });
    return;
  }
  await scope.networkDb.taskX402Payment.create({
    data: {
      ...charge,
      taskId: task.id,
      agentId: await createAgent(),
      idempotencyKey: randomUUID(),
      caip2Network: "eip155:8453",
      asset: "fixture",
      amount: "1",
      payTo: "fixture",
      status: "REFUNDED",
      refundKind: "OPERATOR_GOODWILL",
      signAttemptCount: 1,
    },
  });
}

async function createCoworker() {
  const slug = randomUUID();
  const vendor = await prisma.vendor.create({
    data: { name: "Daily cap fixture", slug },
  });
  vendorIds.push(vendor.id);
  const coworker = await prisma.coworker.create({
    data: { name: "Daily cap fixture", slug, vendorId: vendor.id },
  });
  return coworker.id;
}

/** A running Coworker Task in the bot's workspace, created by `creator`. */
async function addCoworkerTask(
  bot: Bot,
  coworkerId: string,
  creator: "bot" | "person",
  createdAt = new Date(),
) {
  const task = await prisma.task.create({
    data: {
      ownerId: bot.userId,
      ...(creator === "bot"
        ? { creatorSokoBotId: bot.id }
        : { creatorUserId: bot.userId }),
      workspaceId: bot.workspaceId,
      assigneeId: coworkerId,
      name: "Daily cap fixture",
      status: "RUNNING",
      createdAt,
    },
  });
  return task.id;
}

/** The record of a bot's action on a Task, as `assignTask` writes it. */
async function delegate(
  bot: Bot,
  taskId: string,
  action: string,
  createdAt = new Date(),
) {
  const turn = await addTurn(bot);
  await prisma.sokoBotDelegation.create({
    data: {
      turnId: turn.id,
      toolCallId: randomUUID(),
      kind: "TASK",
      action,
      taskId,
      createdAt,
    },
  });
}

/** What a Coworker charged on a Task: its event, debit and link. */
async function addCoworkerCharge(
  bot: Bot,
  taskId: string,
  coworkerId: string,
  cents: bigint,
  options: { createdAt?: Date; refunded?: boolean } = {},
) {
  const event = await prisma.taskEvent.create({
    data: {
      taskId,
      coworkerId,
      cents,
      network: "mainnet",
      createdAt: options.createdAt ?? new Date(),
    },
  });
  const debit = await scope.networkDb.transaction.create({
    data: { amount: -cents, userId: bot.userId },
  });
  await linkTaskEventCharge({
    scope,
    tx: prisma,
    taskEventId: event.id,
    transactionId: debit.id,
  });
  if (!options.refunded) return;
  const refund = await scope.networkDb.transaction.create({
    data: { amount: cents, userId: bot.userId },
  });
  await scope.networkDb.taskPaymentClaim.create({
    data: {
      taskEventId: event.id,
      transactionId: debit.id,
      refundTransactionId: refund.id,
      network: "Mainnet",
      blockchainIdentifier: randomUUID(),
      purchasePayload: {},
      status: "REFUNDED",
    },
  });
}

function addContactSearch(bot: Bot, cents: bigint, createdAt = new Date()) {
  return prisma.contactPeopleSearch.create({
    data: {
      workspaceId: bot.workspaceId,
      query: "Daily cap fixture",
      requested: 1,
      chargedCents: cents,
      sokoBotId: bot.id,
      createdAt,
    },
  });
}

function addTurn(bot: Bot, createdAt = new Date()) {
  return prisma.sokoBotTurn.create({
    data: {
      sokoBotId: bot.id,
      workspaceId: bot.workspaceId,
      clientTurnId: randomUUID(),
      source: "CHAT",
      userMessage: "Daily cap fixture",
      capabilityNames: [],
      deadlineAt: new Date(),
      createdAt,
    },
  });
}

/** Media in the bot's workspace; the key says which turn asked for it. */
async function addImage(
  bot: Bot,
  cents: bigint | null,
  idempotencyKey: string,
  createdAt = new Date(),
  extra: Partial<Prisma.ProjectImageJobUncheckedCreateInput> = {},
) {
  const project = await prisma.project.create({
    data: { workspaceId: bot.workspaceId, name: "Daily cap fixture" },
  });
  return prisma.projectImageJob.create({
    data: {
      projectId: project.id,
      workspaceId: bot.workspaceId,
      requestedByUserId: bot.userId,
      kind: "GENERATE",
      model: "fixture",
      prompt: "fixture",
      settings: {},
      chargedCents: cents,
      idempotencyKey,
      createdAt,
      ...extra,
    },
  });
}

/** Every row the limit counts for this bot. */
async function spendRows(bot: Bot) {
  return {
    usage: await scope.networkDb.sokoBotUsage.findMany({
      where: { sokoBotId: bot.id },
    }),
    jobs: await scope.networkDb.job.findMany({
      where: { creatorSokoBotId: bot.id },
    }),
    searches: await prisma.contactPeopleSearch.findMany({
      where: { sokoBotId: bot.id },
    }),
    images: await prisma.projectImageJob.findMany({
      where: { workspaceId: bot.workspaceId },
    }),
    transactions: await scope.networkDb.transaction.findMany({
      where: { userId: bot.userId },
      orderBy: { id: "asc" },
    }),
  };
}

describe.skipIf(!enabled)("the daily credit limit (PostgreSQL)", () => {
  afterAll(async () => {
    const inBots = { in: botIds };
    await scope.networkDb.job.deleteMany({
      where: { workspaceId: { in: workspaceIds } },
    });
    await scope.networkDb.sokoBotUsage.deleteMany({
      where: { sokoBotId: inBots },
    });
    const debits = { transaction: { userId: { in: userIds } } };
    await scope.networkDb.taskX402Payment.deleteMany({ where: debits });
    await scope.networkDb.taskPaymentClaim.deleteMany({ where: debits });
    await prisma.task.deleteMany({
      where: { workspaceId: { in: workspaceIds } },
    });
    await scope.networkDb.transaction.deleteMany({
      where: { userId: { in: userIds } },
    });
    const pricings = await scope.networkDb.agent.findMany({
      where: { id: { in: agentIds } },
      select: { pricingId: true },
    });
    await scope.networkDb.agent.deleteMany({ where: { id: { in: agentIds } } });
    await scope.networkDb.agentPricing.deleteMany({
      where: { id: { in: pricings.map((row) => row.pricingId) } },
    });
    await prisma.contactPeopleSearch.deleteMany({
      where: { workspaceId: { in: workspaceIds } },
    });
    await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    const inVendors = { vendorId: { in: vendorIds } };
    await prisma.coworker.deleteMany({ where: inVendors });
    await prisma.vendor.deleteMany({ where: { id: inVendors.vendorId } });
  });

  it("allows a spend up to the limit exactly and refuses one cent more", async () => {
    const bot = await createBot(10);
    await addUsage(bot, credits(4));

    expect(await dailyCreditCapRefusalNow(bot.id, credits(6))).toBeNull();
    expect(await dailyCreditCapRefusalNow(bot.id, credits(6) + 1n)).toContain(
      "daily credit limit is 10 credits; it spent 4 in the last 24 hours, so 6 are left",
    );
    expect(await dailyCreditCentsLeft(bot.id)).toBe(credits(6));
  });

  it("says nothing is left from the cent that reaches the limit", async () => {
    const bot = await createBot(10);
    await addUsage(bot, credits(10) - 1n);
    expect(await dailyCreditCapRefusalNow(bot.id, 0n)).toBeNull();

    await addUsage(bot, 1n);
    expect(await dailyCreditCapRefusalNow(bot.id, 0n)).toContain("so 0 are");

    await addUsage(bot, credits(1));
    expect(await dailyCreditCapRefusalNow(bot.id, 0n)).toContain("so 0 are");
    expect(await dailyCreditCentsLeft(bot.id)).toBe(0n);
  });

  it("changes no row when it refuses", async () => {
    const bot = await createBot(10);
    const turn = await addTurn(bot);
    await addUsage(bot, credits(4));
    await addJob(bot, -credits(3));
    await addContactSearch(bot, credits(2));
    await addImage(bot, credits(1), `soko-bot:${turn.id}:image`);
    const before = await spendRows(bot);

    expect(await dailyCreditCapRefusalNow(bot.id, 1n)).not.toBeNull();
    expect(await dailyCreditCentsLeft(bot.id)).toBe(0n);

    expect(await spendRows(bot)).toEqual(before);
  });

  it("never refuses a bot without a limit, and refuses any spend at a limit of 0", async () => {
    expect(await dailyCreditCapRefusalNow(randomUUID(), 1n)).toBeNull();

    const unlimited = await createBot(null);
    await addUsage(unlimited, credits(1_000));
    expect(
      await dailyCreditCapRefusalNow(unlimited.id, credits(1_000)),
    ).toBeNull();
    expect(await dailyCreditCentsLeft(unlimited.id)).toBeNull();

    const stopped = await createBot(0);
    expect(await dailyCreditCapRefusalNow(stopped.id, 0n)).not.toBeNull();
    expect(await dailyCreditCapRefusalNow(stopped.id, 1n)).not.toBeNull();
  });

  it("counts every kind of spend from the start of the window on, and nothing else", async () => {
    const bot = await createBot(100);
    const other = await createBot(100);
    const since = new Date(Date.now() - DAILY_CREDIT_CAP_WINDOW_MS);
    const early = new Date(since.getTime() - 1);
    // A turn may start one window before the media it asked for.
    const oldestTurn = await addTurn(
      bot,
      new Date(since.getTime() - DAILY_CREDIT_CAP_WINDOW_MS),
    );
    const staleTurn = await addTurn(
      bot,
      new Date(since.getTime() - DAILY_CREDIT_CAP_WINDOW_MS - 1),
    );
    const otherTurn = await addTurn(other);

    // Counted: one of each, exactly at the start of the window.
    await addUsage(bot, 1n, since);
    await addJob(bot, -10n, { createdAt: since });
    await addContactSearch(bot, 100n, since);
    await addImage(bot, 1_000n, `soko-bot:${oldestTurn.id}:a`, since);
    await addTaskCharge(bot, -10_000n, { createdAt: since });

    // Not counted.
    await addUsage(bot, 7n, early);
    await addUsage(other, 7n);
    await addJob(bot, -7n, { createdAt: early });
    await addJob(bot, -7n, { refunded: true });
    // A credit on a Job's transaction does not give room back.
    await addJob(bot, 7n);
    await addJob(other, -7n);
    await addTaskCharge(bot, -7n, { createdAt: early });
    await addTaskCharge(bot, -7n, { refunded: "x402" });
    await addTaskCharge(bot, -7n, { refunded: "masumi" });
    await addTaskCharge(other, -7n);
    await addContactSearch(bot, 7n, early);
    await addContactSearch(other, 7n);
    await addImage(bot, 7n, `soko-bot:${oldestTurn.id}:b`, early);
    await addImage(bot, 7n, `soko-bot:${staleTurn.id}:a`);
    await addImage(bot, 7n, `soko-bot:${otherTurn.id}:a`);
    await addImage(bot, 7n, `studio:${oldestTurn.id}:a`);
    await addImage(other, 7n, `soko-bot:${oldestTurn.id}:c`);

    expect(await botCreditsSpentSince(prisma, bot, since)).toBe(11_111n);
  });

  it("counts media by what it was or may still be charged", async () => {
    const bot = await createBot(100);
    const turn = await addTurn(bot);
    const now = new Date();
    const add = (
      cents: bigint | null,
      extra: Partial<Prisma.ProjectImageJobUncheckedCreateInput>,
    ) =>
      addImage(bot, cents, `soko-bot:${turn.id}:${randomUUID()}`, now, extra);

    // Charged on delivery only: these three end without a charge.
    for (const status of ["FAILED", "CANCELED", "ORPHANED"] as const)
      await add(7n, { status, letteringQuoteCents: 7n });
    // An old job without a price hides neither the others nor its lettering.
    await add(null, { status: "RUNNING", letteringQuoteCents: 1n });
    // The provider may still deliver this one.
    await add(10n, { status: "SUBMISSION_UNCERTAIN" });
    // After delivery the lettering is its own job, which can fail too.
    for (const [key, status] of [
      ["studio-lettering", "RUNNING"],
      ["studio-realistic", "SUCCEEDED"],
      ["studio-lettering", "FAILED"],
    ] as const) {
      const first = await add(100n, {
        status: "SUCCEEDED",
        letteringQuoteCents: 1_000n,
      });
      await addImage(bot, 1_000n, `${key}:${first.id}`, now, {
        projectId: first.projectId,
        status,
      });
    }

    const since = new Date(now.getTime() - DAILY_CREDIT_CAP_WINDOW_MS);
    expect(await botCreditsSpentSince(prisma, bot, since)).toBe(2_311n);
  });

  it("lets only one of two Serializable spends on separate connections fit under the limit", async () => {
    const bot = await createBot(10);
    const pids: number[] = [];
    let attempts = 0;
    let release: () => void = () => undefined;
    const bothChecked = new Promise<void>((resolve) => {
      release = resolve;
    });

    // Check, then debit, as the x402 payer transaction does.
    const spend = () =>
      scope.netTransaction(
        async (tx) => {
          const pid = await backendPid(tx);
          const refusal = await dailyCreditCapRefusal(tx, bot.id, credits(6));
          attempts += 1;
          if (attempts <= 2) {
            pids.push(pid);
            if (attempts === 2) release();
            await bothChecked;
          }
          if (!refusal) await addUsage(bot, credits(6), new Date(), tx);
          return refusal;
        },
        "Daily cap fixture conflict",
        Prisma.TransactionIsolationLevel.Serializable,
      );
    const results = await Promise.all([spend(), spend()]);

    expect(new Set(pids).size).toBe(2);
    expect(results.filter((refusal) => refusal === null)).toHaveLength(1);
    expect(results.find((refusal) => refusal !== null)).toContain(
      "it spent 6 in",
    );
    // The loser retried after the conflict, and left nothing behind.
    expect(attempts).toBeGreaterThan(2);
    const rows = await spendRows(bot);
    expect(rows.usage).toHaveLength(1);
    expect(rows.transactions).toHaveLength(1);
  });

  it("counts what Coworkers charge and hire on Tasks the bot created, or assigned from then on", async () => {
    const bot = await createBot(100);
    const other = await createBot(100);
    const coworkerId = await createCoworker();
    const now = Date.now();
    const since = new Date(now - DAILY_CREDIT_CAP_WINDOW_MS);
    const before = new Date(since.getTime() - 60_000);
    const assignedAt = new Date(now - 60_000);

    const made = await addCoworkerTask(bot, coworkerId, "bot", before);
    const assigned = await addCoworkerTask(bot, coworkerId, "person", before);
    await delegate(bot, assigned, "assign_task", assignedAt);
    // Assigned twice, and created and assigned: each charge still counts once.
    await delegate(bot, assigned, "assign_task");
    await delegate(bot, made, "assign_task");

    // Counted.
    await addCoworkerCharge(bot, made, coworkerId, 1n, { createdAt: since });
    await addCoworkerCharge(bot, assigned, coworkerId, 10n, {
      createdAt: assignedAt,
    });
    await addJob(bot, -100n, { hire: { taskId: made, coworkerId } });
    await addJob(bot, -1_000n, { hire: { taskId: assigned, coworkerId } });

    // Not counted: too old, before the assignment, or given back.
    await addCoworkerCharge(bot, made, coworkerId, 7n, { createdAt: before });
    const early = { createdAt: new Date(assignedAt.getTime() - 1) };
    await addCoworkerCharge(bot, assigned, coworkerId, 7n, early);
    await addJob(bot, -7n, {
      ...early,
      hire: { taskId: assigned, coworkerId },
    });
    await addCoworkerCharge(bot, made, coworkerId, 7n, { refunded: true });
    await addJob(bot, -7n, {
      refunded: true,
      hire: { taskId: made, coworkerId },
    });
    // Nor what the bot only followed or a person or another bot handed over.
    const followed = await addCoworkerTask(bot, coworkerId, "person");
    await delegate(bot, followed, "follow_subtask");
    await addCoworkerCharge(bot, followed, coworkerId, 7n);
    const others = await addCoworkerTask(other, coworkerId, "bot");
    await addCoworkerCharge(other, others, coworkerId, 7n);

    expect(await botCreditsSpentSince(prisma, bot, since)).toBe(1_111n);
    expect(await botCreditsSpentSince(prisma, other, since)).toBe(7n);
  });

  it("refuses a Task's Coworker charge for each bot that handed the Task over", async () => {
    const creator = await createBot(null);
    const assigner = await createBot(10);
    const coworkerId = await createCoworker();
    const taskId = await addCoworkerTask(creator, coworkerId, "bot");
    const refusing = (cents: bigint) =>
      botRefusingTaskCharge(prisma, taskId, cents);
    expect(await refusing(credits(1_000))).toBeNull();

    await delegate(assigner, taskId, "assign_task");
    expect(await refusing(credits(10))).toBeNull();
    expect(await refusing(credits(10) + 1n)).toBe(assigner.id);
    // A Coworker learns that the limit refused it, not what the bot spends.
    await expect(
      requireTaskDailyCredits(prisma, taskId, credits(11)),
    ).rejects.toMatchObject({
      status: 422,
      message: expect.not.stringMatching(/\d/),
    });

    // A removed bot has no owner who could raise its limit.
    await prisma.sokoBot.update({
      where: { id: assigner.id },
      data: { archivedAt: new Date() },
    });
    expect(await refusing(credits(11))).toBeNull();
  });

  it("holds a Task that several bots assigned to each bot's limit, in any order", async () => {
    const roomy = await createBot(100);
    const tight = await createBot(10);
    const coworkerId = await createCoworker();
    for (const [first, later] of [
      [roomy, tight],
      [tight, roomy],
    ] as const) {
      const taskId = await addCoworkerTask(roomy, coworkerId, "person");
      const assignedAt = new Date(Date.now() - 60_000);
      await delegate(first, taskId, "assign_task", assignedAt);
      await delegate(later, taskId, "assign_task", assignedAt);
      expect(await botRefusingTaskCharge(prisma, taskId, credits(11))).toBe(
        tight.id,
      );
      await addCoworkerCharge(roomy, taskId, coworkerId, credits(3));
    }
    const since = new Date(Date.now() - DAILY_CREDIT_CAP_WINDOW_MS);
    for (const bot of [roomy, tight])
      expect(await botCreditsSpentSince(prisma, bot, since)).toBe(credits(6));
  });

  it("lets only one of two Coworker charges on two Tasks of the bot fit under the limit", async () => {
    const bot = await createBot(10);
    const coworkerId = await createCoworker();
    const tasks = [
      await addCoworkerTask(bot, coworkerId, "bot"),
      await addCoworkerTask(bot, coworkerId, "person"),
    ] as const;
    await delegate(bot, tasks[1], "assign_task");
    const pids: number[] = [];
    let attempts = 0;
    let release: () => void = () => undefined;
    const bothChecked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const charge = (taskId: string) =>
      serializableTransaction(async (tx) => {
        const pid = await backendPid(tx);
        const refused = await botRefusingTaskCharge(tx, taskId, credits(6));
        attempts += 1;
        if (attempts <= 2) {
          pids.push(pid);
          if (attempts === 2) release();
          await bothChecked;
        }
        if (refused) return false;
        const event = await tx.taskEvent.create({
          data: { taskId, coworkerId, cents: credits(6), network: "mainnet" },
        });
        const id = randomUUID();
        await tx.$executeRaw`INSERT INTO ${scope.networkTable("Transaction")}
          ("id", "amount", "userId", "updatedAt")
          VALUES (${id}, ${-credits(6)}, ${bot.userId}, NOW())`;
        await linkTaskEventCharge({
          scope,
          tx,
          taskEventId: event.id,
          transactionId: id,
        });
        return true;
      }, "Daily cap fixture conflict");
    const results = await Promise.all(tasks.map(charge));

    expect(new Set(pids).size).toBe(2);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(attempts).toBeGreaterThan(2);
    const since = new Date(Date.now() - DAILY_CREDIT_CAP_WINDOW_MS);
    expect(await botCreditsSpentSince(prisma, bot, since)).toBe(credits(6));
  });
});
