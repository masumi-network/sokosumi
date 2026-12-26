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

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  botCreditsSpentSince,
  DAILY_CREDIT_CAP_WINDOW_MS,
  dailyCreditCapRefusal,
  dailyCreditCapRefusalNow,
  dailyCreditCentsLeft,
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

/** A Job the bot created, with a transaction of `amount` (a debit is < 0). */
async function addJob(
  bot: Bot,
  amount: bigint,
  options: { createdAt?: Date; refunded?: boolean } = {},
) {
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
      agentId: agent.id,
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
      creatorSokoBotId: bot.id,
      transactionId: transaction.id,
      refundedTransactionId: refund?.id ?? null,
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
      where: { creatorSokoBotId: inBots },
    });
    await scope.networkDb.sokoBotUsage.deleteMany({
      where: { sokoBotId: inBots },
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

    // Not counted.
    await addUsage(bot, 7n, early);
    await addUsage(other, 7n);
    await addJob(bot, -7n, { createdAt: early });
    await addJob(bot, -7n, { refunded: true });
    // A credit on a Job's transaction does not give room back.
    await addJob(bot, 7n);
    await addJob(other, -7n);
    await addContactSearch(bot, 7n, early);
    await addContactSearch(other, 7n);
    await addImage(bot, 7n, `soko-bot:${oldestTurn.id}:b`, early);
    await addImage(bot, 7n, `soko-bot:${staleTurn.id}:a`);
    await addImage(bot, 7n, `soko-bot:${otherTurn.id}:a`);
    await addImage(bot, 7n, `studio:${oldestTurn.id}:a`);
    await addImage(other, 7n, `soko-bot:${oldestTurn.id}:c`);

    expect(await botCreditsSpentSince(prisma, bot, since)).toBe(1_111n);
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
});
