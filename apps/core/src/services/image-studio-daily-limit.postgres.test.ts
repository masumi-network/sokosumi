/**
 * A Soko Bot's media against the owner's daily credit limit on a real
 * PostgreSQL. Only the provider, Blob and Project access are mocked.
 */
import { randomUUID } from "node:crypto";
import { convertCreditsToCents } from "@sokosumi/utils";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const { submitToQueue, afterBalanceRead } = vi.hoisted(() => ({
  submitToQueue: vi.fn(),
  afterBalanceRead: {
    run: undefined as ((tx: unknown) => Promise<void>) | undefined,
  },
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      FAL_KEY: "k",
      BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
      IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
    }),
    getBetterAuthPublicBaseUrl: () => null,
  };
});
vi.mock("@vercel/blob", () => ({ put: vi.fn() }));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: async (input: object) => input,
  requireProjectAccessForUser: async (input: object) => input,
}));
vi.mock("@/lib/image-studio/fal-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/image-studio/fal-client")>()),
  submitToQueue,
}));
vi.mock("@/lib/credits/balance", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/credits/balance")>();
  return {
    ...actual,
    getBalance: async (...args: Parameters<typeof actual.getBalance>) => {
      const balance = await actual.getBalance(...args);
      await afterBalanceRead.run?.(args[3]);
      return balance;
    },
  };
});

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { dailyCreditCapRefusalNow } from "@/lib/soko-bot/daily-credit-cap";
import { createImageJob } from "@/services/image-studio-jobs.service";
import { backendPid } from "@/test/lock-wait";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const scope = createNetworkScope("mainnet");
const credits = convertCreditsToCents;
/** What one picture below costs. */
const PRICE = 8;

describe.skipIf(!enabled)("media under the daily credit limit", () => {
  const userId = randomUUID();
  const workspaceId = randomUUID();
  let projectId: string;
  let botId: string;

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Daily limit fixture",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    projectId = (
      await prisma.project.create({
        data: { workspaceId, name: "Daily limit fixture" },
      })
    ).id;
    botId = (await prisma.sokoBot.create({ data: { userId, workspaceId } })).id;
    const amount = credits(1_000);
    const grant = await scope.networkDb.transaction.create({
      data: { userId, amount },
    });
    await scope.networkDb.creditBucket.create({
      data: { userId, amount, sourceTransactionId: grant.id },
    });
  });

  beforeEach(() => {
    submitToQueue.mockReset().mockImplementation(async () => ({
      kind: "queued",
      requestId: randomUUID(),
    }));
  });

  afterEach(async () => {
    afterBalanceRead.run = undefined;
    await prisma.projectImageJob.deleteMany({ where: { workspaceId } });
  });

  afterAll(async () => {
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await scope.networkDb.creditBucket.deleteMany({ where: { userId } });
    await scope.networkDb.transaction.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  async function startTurn(dailyCreditCap: number | null) {
    await prisma.sokoBot.update({
      where: { id: botId },
      data: { dailyCreditCap },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: botId,
        workspaceId,
        clientTurnId: randomUUID(),
        source: "CHAT",
        userMessage: "Daily limit fixture",
        capabilityNames: [],
        deadlineAt: new Date(),
      },
    });
    return turn.id;
  }

  const generate = (idempotencyKey: string) =>
    createImageJob({
      projectId,
      workspaceId,
      userId,
      idempotencyKey,
      sessionId: null,
      modelId: "gemini-flash",
      settings: {
        aspectRatio: "1:1",
        resolution: "1K",
        outputFormat: "png",
        seed: null,
      },
      prompt: "A cup of coffee",
      referenceAssetIds: [],
      parentAssetId: null,
    });

  const jobs = () =>
    prisma.projectImageJob.findMany({ where: { workspaceId } });

  it("starts only one of two generations on separate connections that fit alone but not together", async () => {
    const turnId = await startTurn(PRICE + 2);
    expect(await dailyCreditCapRefusalNow(botId, 0n)).toBeNull();
    const pids: number[] = [];
    const bothRead = Promise.withResolvers<void>();
    afterBalanceRead.run = async (tx) => {
      if (pids.length === 2) return;
      pids.push(await backendPid(tx as Parameters<typeof backendPid>[0]));
      if (pids.length === 2) bothRead.resolve();
      await bothRead.promise;
    };

    const results = await Promise.allSettled([
      generate(`soko-bot:${turnId}:a`),
      generate(`soko-bot:${turnId}:b`),
    ]);

    expect(new Set(pids).size).toBe(2);
    expect(await jobs()).toMatchObject([{ chargedCents: credits(PRICE) }]);
    expect(submitToQueue).toHaveBeenCalledOnce();
    expect(results.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(results.find(({ status }) => status === "rejected")).toMatchObject({
      reason: {
        status: 422,
        message: expect.stringContaining(`it spent ${PRICE} in`),
      },
    });
  });

  it("starts a generation that reaches the limit exactly, and changes nothing when it refuses the next", async () => {
    const turnId = await startTurn(PRICE);
    const first = await generate(`soko-bot:${turnId}:a`);
    const before = await jobs();

    await expect(generate(`soko-bot:${turnId}:b`)).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining("so 0 are left"),
    });

    expect(await jobs()).toEqual(before);
    expect(submitToQueue).toHaveBeenCalledOnce();
    // A retry of the first gets its job back, not a refusal.
    expect((await generate(`soko-bot:${turnId}:a`)).id).toBe(first.id);
  });

  it("counts the lettering a picture still has to pay for", async () => {
    const turnId = await startTurn(PRICE + 2);
    const picture = {
      projectId,
      workspaceId,
      requestedByUserId: userId,
      kind: "GENERATE" as const,
      model: "fixture",
      prompt: "fixture",
      settings: {},
      chargedCents: credits(1),
      idempotencyKey: `soko-bot:${turnId}:a`,
    };
    const { id } = await prisma.projectImageJob.create({ data: picture });
    expect(await dailyCreditCapRefusalNow(botId, credits(PRICE))).toBeNull();

    await prisma.projectImageJob.update({
      where: { id },
      data: { letteringQuoteCents: credits(2) },
    });
    await expect(generate(`soko-bot:${turnId}:b`)).rejects.toMatchObject({
      message: expect.stringContaining("it spent 3 in"),
    });
  });

  it("holds back no media without a limit or without a bot's turn in its key", async () => {
    const turnId = await startTurn(null);
    await generate(`soko-bot:${turnId}:a`);
    await startTurn(1);
    await generate(randomUUID());
    await generate("soko-bot:not-a-turn:a");
    expect(await jobs()).toHaveLength(3);
  });
});
