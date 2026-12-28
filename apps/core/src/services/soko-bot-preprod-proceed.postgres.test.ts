/**
 * A Preprod Soko Bot turn has three states: admitted once, runs to the end,
 * a reset wipes. Admission (`requirePreprodTurnMayProceed`, in the
 * reservation's or a takeover's transaction) is the only check of permission,
 * Organization membership and the pause; refused, nothing is saved. After
 * it, only the generation is checked, where a write is fenced
 * (`networkStamp`) and in settlement, which decides the charge and the reply
 * together. Each case is a reviewer's reproduction of #8659 (Codex Astra,
 * Gemini Carbon), rewritten for that rule, on a private copy of a migrated
 * split database, with only the model, Eve and the operator's timing faked.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… DATABASE_SCHEMA_SHARED=shared DATABASE_SCHEMA_MAINNET=mainnet DATABASE_SCHEMA_PREPROD=preprod pnpm --filter core test src/services/soko-bot-preprod-proceed.postgres.test.ts
 *
 * The long hold (a classifier call held past the 45-second stale heartbeat)
 * holds a Serializable reservation's row for 46 seconds, so it runs only with
 * RUN_SOKO_BOT_RESERVATION_HOLD=true.
 */
import { ownerTurnSnapshot } from "@/test-fixtures/soko-bot-owner-snapshot";
import "@hono/zod-openapi";

import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { expectCoreLog } from "@/test/core-log";
import { onSplitLayout } from "@/test/split-layout";

const privateDatabase = await vi.hoisted(async () => {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (
    process.env.RUN_DATABASE_INTEGRATION_TESTS !== "true" ||
    !source?.startsWith("postgres") ||
    process.env.DATABASE_SCHEMA_PREPROD !== "preprod"
  )
    return undefined;
  const { copyPostgresTestDatabase } = await import(
    "@/test/postgres-database-copy"
  );
  const copy = await copyPostgresTestDatabase(source, "preprod_proceed_test");
  vi.stubEnv("DATABASE_URL", copy.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
  vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
  return copy;
});

const fixture = vi.hoisted(() => ({
  pools: [] as Pool[],
  /** Runs before the real Mainnet wallet check. */
  beforeFunding: undefined as (() => Promise<void>) | undefined,
  /** Out-of-credits notices posted in an owner's chat. */
  notices: 0,
  /** Runs in settlement's transaction, after it charged the turn. */
  charged: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@vercel/functions", async (load) => {
  const actual = await load<typeof import("@vercel/functions")>();
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      fixture.pools.push(pool);
      actual.attachDatabasePool(pool);
    },
    waitUntil: vi.fn(),
  };
});
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: vi.fn(async () => undefined),
  publishChatRoomMessageRealtime: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/chat-room-message-created-effects", () => ({
  emitChatRoomMessageCreatedEffects: vi.fn(),
  invalidateChatRoomMessageReaders: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/chat-human-mentions", async (load) => ({
  ...(await load<typeof import("@/helpers/chat-human-mentions")>()),
  emitChatMessageNotifications: vi.fn(),
}));
vi.mock("@/lib/soko-bot/preference-capture", async (load) => ({
  ...(await load<typeof import("@/lib/soko-bot/preference-capture")>()),
  capturePreference: vi.fn(async () => null),
}));
// The real Mainnet wallet check and charge; a case may look or act there.
vi.mock("./soko-bot-billing.service", async (load) => {
  const actual = await load<typeof import("./soko-bot-billing.service")>();
  return {
    ...actual,
    requireSokoBotTurnFunding: async (
      ...args: Parameters<typeof actual.requireSokoBotTurnFunding>
    ) => {
      await fixture.beforeFunding?.();
      return actual.requireSokoBotTurnFunding(...args);
    },
    notifySokoBotOutOfCredits: async (
      ...args: Parameters<typeof actual.notifySokoBotOutOfCredits>
    ) => {
      fixture.notices += 1;
      return actual.notifySokoBotOutOfCredits(...args);
    },
    recordSokoBotTurnUsage: async (
      ...args: Parameters<typeof actual.recordSokoBotTurnUsage>
    ) => {
      const result = await actual.recordSokoBotTurnUsage(...args);
      await fixture.charged?.();
      return result;
    },
  };
});

const COLD_IMPORT_TIMEOUT_MS = 60_000;
const HOLD = process.env.RUN_SOKO_BOT_RESERVATION_HOLD === "true";

describe.runIf(Boolean(privateDatabase) && onSplitLayout)(
  "May a Preprod turn proceed now",
  () => {
    let prisma: typeof import("@/lib/db/prisma").default;
    let control: typeof import("@/helpers/preprod-control");
    let transactions: typeof import("@/lib/db/transaction");
    let wallet: import("@/lib/db/network-scope").NetworkDb;
    let ControlPlane: typeof import("./soko-bot-control-plane.service").SokoBotControlPlane;
    let preset: typeof import("@/lib/soko-bot/classifier").presetClassificationResult;

    beforeAll(async () => {
      prisma = (await import("@/lib/db/prisma")).default;
      control = await import("@/helpers/preprod-control");
      transactions = await import("@/lib/db/transaction");
      wallet = (await import("@/lib/db/network-scope")).createNetworkScope(
        "mainnet",
      ).networkDb;
      ControlPlane = (await import("./soko-bot-control-plane.service"))
        .SokoBotControlPlane;
      preset = (await import("@/lib/soko-bot/classifier"))
        .presetClassificationResult;
    }, COLD_IMPORT_TIMEOUT_MS);

    afterAll(async () => {
      try {
        await Promise.all(fixture.pools.map((pool) => pool.end()));
      } finally {
        vi.unstubAllEnvs();
        await privateDatabase?.drop();
      }
    });

    async function openPreprod(generation = 3) {
      for (const [key, cursorId] of [
        [control.PREPROD_PAUSE_KEY, "open"],
        [control.PREPROD_GENERATION_KEY, String(generation)],
      ] as const) {
        await prisma.syncMetadata.upsert({
          where: { key },
          create: { key, cursorId, lastSyncedAt: new Date() },
          update: { cursorId },
        });
      }
    }

    async function user(role: "user" | "admin", preprodEnabled: boolean) {
      const id = randomUUID();
      await prisma.user.create({
        data: {
          id,
          name: `Asker ${role}`,
          email: `${id}@example.test`,
          emailVerified: true,
          role,
          preprodEnabled,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      return id;
    }

    /** A person with Preprod access on their own flag, and their bot, funded. */
    async function seed() {
      await openPreprod();
      const userId = await user("user", true);
      const { createPersonalWorkspace } = await import(
        "@/helpers/personal-workspace"
      );
      const { id: workspaceId } = await createPersonalWorkspace(userId);
      const bot = await prisma.sokoBot.create({
        data: { userId, workspaceId },
      });
      await wallet.transaction.create({
        data: {
          userId,
          amount: 1_000_000_000_000_000n,
          sourceCreditBucket: {
            create: { userId, amount: 1_000_000_000_000_000n },
          },
        },
      });
      const revoke = async () => {
        await prisma.user.update({
          where: { id: userId },
          data: { preprodEnabled: false },
        });
      };
      const pause = async () => {
        await control.setPreprodPaused({
          paused: true,
          operatorId: userId,
          reason: "Proceed fixture",
        });
      };
      const raise = async () => {
        await control.raisePreprodGeneration();
      };
      return { userId, workspaceId, bot, revoke, pause, raise };
    }

    type Fixture = Awaited<ReturnType<typeof seed>>;
    type Operator = "pause" | "raise" | "revoke";
    const KIND = {
      pause: "preprod_paused",
      raise: "soko_bot_network_stale",
      revoke: "preprod_access_required",
    } as const;

    function plane(
      hooks: {
        classify?: (options: unknown) => Promise<void> | undefined;
        adjust?: (
          result: ReturnType<typeof preset>,
        ) => ReturnType<typeof preset>;
      } = {},
    ) {
      const calls = { classify: 0, runtime: 0 };
      const instance = new ControlPlane(
        {
          createSession: async () => {
            calls.runtime += 1;
            return {
              sessionId: randomUUID(),
              runtimeVersion: "test",
              acceptedAt: new Date().toISOString(),
            };
          },
          streamEvents: () => {
            throw new Error("This fixture stops at admission");
          },
          cancelTurn: async () => undefined,
          resetSession: async () => undefined,
          inspectSession: async () => ({
            healthy: true,
            runtimeVersion: "test",
            sessionStatus: "waiting",
          }),
        },
        undefined,
        {
          classify: async (message, options) => {
            calls.classify += 1;
            await hooks.classify?.(options);
            const result = preset(message, {
              route: "DIRECT_RESPONSE",
              reason: "Fixture without a model call",
            });
            return hooks.adjust?.(result) ?? result;
          },
        },
      );
      return { instance, calls };
    }

    function start(
      { instance }: ReturnType<typeof plane>,
      { userId, workspaceId, bot }: Fixture,
      overrides: Partial<
        Parameters<InstanceType<typeof ControlPlane>["startTurn"]>[0]
      > = {},
    ) {
      return instance.startTurn({
        network: "preprod",
        userId,
        sokoBotId: bot.id,
        workspaceId,
        clientTurnId: randomUUID(),
        message: "How is my board doing?",
        ...overrides,
      });
    }

    const turnsOf = ({ bot }: Fixture) =>
      prisma.sokoBotTurn.findMany({
        where: { sokoBotId: bot.id },
        select: {
          id: true,
          network: true,
          preprodGeneration: true,
          status: true,
          errorKind: true,
        },
      });
    const usageOf = ({ bot }: Fixture) =>
      wallet.sokoBotUsage.count({ where: { sokoBotId: bot.id } });

    /** The started turn's model answers; settlement then decides. */
    async function finish({ bot }: Fixture) {
      const turn = await prisma.sokoBotTurn.findFirstOrThrow({
        where: { sokoBotId: bot.id },
        select: { id: true, leaseToken: true },
      });
      await prisma.sokoBotTurn.update({
        where: { id: turn.id },
        data: { finalAnswer: "All good.", costUsdMicros: 10_000n },
      });
      await new ControlPlane()["settleTurn"]({
        turnId: turn.id,
        status: "COMPLETED",
        leaseToken: turn.leaseToken ?? undefined,
      });
      return prisma.sokoBotTurn.findUniqueOrThrow({
        where: { id: turn.id },
        select: { status: true, errorKind: true },
      });
    }

    /** Runs `after` once the `index`th start transaction has committed. */
    function afterStartCommit(index: 1 | 2, after: () => Promise<void>) {
      const real = transactions.serializableTransaction;
      let seen = 0;
      const spy = vi
        .spyOn(transactions, "serializableTransaction")
        .mockImplementation(async (run, message, timing) => {
          const result = await real(run, message, timing);
          if (message === "Soko Bot turn collided with another request") {
            seen += 1;
            if (seen === index) await after();
          }
          return result;
        });
      onTestFinished(() => spy.mockRestore());
    }

    /** Runs `before` as the first start transaction begins. */
    function beforeStart(before: () => Promise<void>) {
      const real = transactions.serializableTransaction;
      const spy = vi
        .spyOn(transactions, "serializableTransaction")
        .mockImplementation(async (run, message, timing) => {
          if (message === "Soko Bot turn collided with another request") {
            spy.mockRestore();
            await before();
          }
          return real(run, message, timing);
        });
      onTestFinished(() => spy.mockRestore());
    }

    /** Resolves once another connection waits for a lock in this database. */
    async function lockWaited(settled: Promise<unknown>) {
      let done = false;
      const stop = () => {
        done = true;
      };
      settled.then(stop, stop);
      while (!done) {
        const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (waiting > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }

    describe("admitted once, then runs to the end (Astra 1, 2)", () => {
      it("a raise before a direct start's admission admits it at the new generation, the first it observes", async () => {
        const world = await seed();
        beforeStart(world.raise);
        const stub = plane();
        await expect(start(stub, world)).resolves.toMatchObject({
          status: "RUNNING",
        });
        await expect(turnsOf(world)).resolves.toEqual([
          expect.objectContaining({ preprodGeneration: 4, status: "RUNNING" }),
        ]);
      });

      it.each(["pause", "raise", "revoke"] as const)(
        "a %s before admission of work saved at generation 3 saves nothing and calls no model",
        async (operator: Operator) => {
          const world = await seed();
          beforeStart(world[operator]);
          const stub = plane();
          await expect(
            start(stub, world, { expectedPreprodGeneration: 3 }),
          ).rejects.toMatchObject({
            kind: KIND[operator],
          });
          expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
          await expect(turnsOf(world)).resolves.toEqual([]);
          await expect(usageOf(world)).resolves.toBe(0);
        },
      );

      it.each(["pause", "revoke"] as const)(
        "a %s right after the reservation commits: the turn runs and is charged once",
        async (operator: Operator) => {
          const world = await seed();
          afterStartCommit(1, world[operator]);
          const stub = plane();
          await expect(start(stub, world)).resolves.toMatchObject({
            status: "RUNNING",
          });
          expect(stub.calls).toEqual({ classify: 1, runtime: 1 });
          await expect(finish(world)).resolves.toEqual({
            status: "COMPLETED",
            errorKind: null,
          });
          await expect(usageOf(world)).resolves.toBe(1);
        },
      );

      it("a raise right after the reservation commits is stale at the turn's fenced start: no runtime, no row, no charge", async () => {
        const world = await seed();
        afterStartCommit(1, world.raise);
        const stub = plane();
        await expect(start(stub, world)).rejects.toMatchObject({
          kind: KIND.raise,
        });
        // The classifier ran (Sokosumi's overhead); the turn never started.
        expect(stub.calls).toEqual({ classify: 1, runtime: 0 });
        await expect(turnsOf(world)).resolves.toEqual([]);
        await expect(usageOf(world)).resolves.toBe(0);
      });

      it.each([
        ["pause", "COMPLETED", null, 1],
        ["revoke", "COMPLETED", null, 1],
        ["raise", "FAILED", KIND.raise, 0],
      ] as const)(
        "a %s after the turn starts: it runs, settlement ends it %s (%s), charges %s",
        async (operator, status, errorKind, charges) => {
          const world = await seed();
          afterStartCommit(2, world[operator]);
          const stub = plane();
          await expect(start(stub, world)).resolves.toMatchObject({
            status: "RUNNING",
          });
          expect(stub.calls).toEqual({ classify: 1, runtime: 1 });
          await expect(finish(world)).resolves.toEqual({ status, errorKind });
          await expect(usageOf(world)).resolves.toBe(charges);
        },
      );

      it("admits an open turn once and keeps its first generation", async () => {
        const world = await seed();
        const stub = plane();
        await expect(start(stub, world)).resolves.toMatchObject({
          status: "RUNNING",
        });
        expect(stub.calls).toEqual({ classify: 1, runtime: 1 });
        await expect(turnsOf(world)).resolves.toEqual([
          expect.objectContaining({ preprodGeneration: 3, status: "RUNNING" }),
        ]);
      });

      // Astra, PR 2 round 3 (2): the reservation's transaction is retried
      // (`retriedTransactionOn`); a retry must not admit a later generation.
      it("a raise after a direct start's first admission read is stale on the retry, never admitted at the new generation", async () => {
        const world = await seed();
        const real = control.requirePreprodTurnMayProceed;
        const reads: (number | string)[] = [];
        const admission = vi
          .spyOn(control, "requirePreprodTurnMayProceed")
          .mockImplementation(async (...args) => {
            try {
              const generation = await real(...args);
              reads.push(generation);
              // Between the first read and its fenced stamp: the stamp's
              // FOR SHARE then fails with 40001 and the transaction reruns.
              if (reads.length === 1) await world.raise();
              return generation;
            } catch (error) {
              reads.push((error as { kind?: string }).kind ?? "error");
              throw error;
            }
          });
        onTestFinished(() => admission.mockRestore());
        const stub = plane();
        await expect(start(stub, world)).rejects.toMatchObject({
          kind: KIND.raise,
        });
        expect(reads).toEqual([3, KIND.raise]);
        expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
        await expect(turnsOf(world)).resolves.toEqual([]);
      });

      // Astra, PR 2 round 3 (3): a Preprod start's own refusals come first;
      // its wallet is checked once a reservation is held, before the model.
      it("an empty wallet is checked after admission and releases the reservation before the classifier", async () => {
        const world = await seed();
        await wallet.creditBucket.updateMany({
          where: { userId: world.userId },
          data: { amount: 0n },
        });
        const atFunding: unknown[] = [];
        fixture.beforeFunding = async () => {
          atFunding.push(...(await turnsOf(world)));
        };
        onTestFinished(() => {
          fixture.beforeFunding = undefined;
        });
        const stub = plane();
        await expect(start(stub, world)).rejects.toMatchObject({
          reason: "credits",
        });
        expect(atFunding).toEqual([
          expect.objectContaining({ status: "QUEUED", preprodGeneration: 3 }),
        ]);
        expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
        await expect(turnsOf(world)).resolves.toEqual([]);
      });

      // Carbon, PR 2 round 3 (2): a self-started start on an empty wallet
      // posted "out of credits" in the owner's chat before Preprod's own
      // refusal. Refused, it checks no wallet and posts nothing.
      it.each(["off", "paused", "unavailable", "stale"] as const)(
        "a self-started Preprod start refused while %s on an empty wallet checks no wallet and posts no notice",
        async (state) => {
          const world = await seed();
          await wallet.creditBucket.updateMany({
            where: { userId: world.userId },
            data: { amount: 0n },
          });
          if (state === "off") {
            const env = await import("@/config/env");
            const spy = vi.spyOn(env, "getEnv").mockReturnValue({
              ...env.getEnv(),
              NETWORK_PREPROD_ENABLED: false,
            });
            onTestFinished(() => spy.mockRestore());
          }
          if (state === "paused") await world.pause();
          if (state === "unavailable") {
            expectCoreLog(
              "error",
              "Could not read the Preprod pause and generation",
            );
            await prisma.syncMetadata.update({
              where: { key: control.PREPROD_GENERATION_KEY },
              data: { cursorId: "invalid" },
            });
          }
          let fundingCalls = 0;
          fixture.beforeFunding = async () => {
            fundingCalls += 1;
          };
          fixture.notices = 0;
          onTestFinished(() => {
            fixture.beforeFunding = undefined;
          });
          const stub = plane();
          await expect(
            start(stub, world, {
              source: "EVENT",
              expectedPreprodGeneration: state === "stale" ? 2 : 3,
            }),
          ).rejects.toMatchObject({
            kind:
              state === "off"
                ? "preprod_off"
                : state === "stale"
                  ? KIND.raise
                  : state === "paused"
                    ? KIND.pause
                    : "preprod_control_unavailable",
          });
          expect({ fundingCalls, notices: fixture.notices }).toEqual({
            fundingCalls: 0,
            notices: 0,
          });
          expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
          await expect(turnsOf(world)).resolves.toEqual([]);
        },
      );
    });

    // Astra, PR 2 round 2 (3): a takeover of a stale reservation is an
    // admission, in the same transaction as its new lease.
    describe("taking over a stale reservation (Astra, round 2: 3)", () => {
      async function staleReservation(world: Fixture, clientTurnId: string) {
        const long = new Date(Date.now() + 600_000);
        return prisma.sokoBotTurn.create({
          data: {
            network: "preprod",
            preprodGeneration: 3,
            sokoBotId: world.bot.id,
            requestedByUserId: world.userId,
            workspaceId: world.workspaceId,
            source: "CHAT",
            status: "QUEUED",
            clientTurnId,
            userMessage: "How is my board doing?",
            capabilityNames: [],
            deadlineAt: long,
            leaseToken: "stopped-starter",
            leaseExpiresAt: new Date(0),
            reconcilerHeartbeatAt: new Date(0),
          },
        });
      }

      it("a pause refuses the takeover, commits no lease and leaves the bot free; reopened, the same key is admitted", async () => {
        const world = await seed();
        const clientTurnId = randomUUID();
        const reservation = await staleReservation(world, clientTurnId);
        await world.pause();
        const stub = plane();
        await expect(
          start(stub, world, { clientTurnId }),
        ).rejects.toMatchObject({ kind: KIND.pause });
        expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
        // No lease or heartbeat committed: the stopped starter's reservation
        // is removed in the refusing transaction.
        await expect(
          prisma.sokoBotTurn.findUnique({ where: { id: reservation.id } }),
        ).resolves.toBeNull();
        // The bot is not busy for the next request.
        const mainnet = plane();
        await expect(
          start(mainnet, world, { network: "mainnet" }),
        ).resolves.toMatchObject({ status: "RUNNING" });
        await prisma.sokoBotTurn.updateMany({
          where: { sokoBotId: world.bot.id, network: "mainnet" },
          data: { status: "COMPLETED", leaseToken: null },
        });
        // Reopened, the same key starts afresh and is admitted.
        await openPreprod();
        await expect(
          start(stub, world, { clientTurnId }),
        ).resolves.toMatchObject({ status: "RUNNING" });
        expect(stub.calls).toEqual({ classify: 1, runtime: 1 });
      });

      it("a revoke refuses the takeover and commits no lease", async () => {
        const world = await seed();
        const clientTurnId = randomUUID();
        const reservation = await staleReservation(world, clientTurnId);
        await world.revoke();
        const stub = plane();
        await expect(
          start(stub, world, { clientTurnId }),
        ).rejects.toMatchObject({ kind: KIND.revoke });
        expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
        await expect(
          prisma.sokoBotTurn.findUnique({ where: { id: reservation.id } }),
        ).resolves.toBeNull();
      });

      // Astra, PR 2 round 3 (4): admission checked the saved asker; the
      // promotion writes the request's. A retry for another asker is refused
      // before the takeover, and the reservation stays as it was.
      it("refuses a retry that carries a different asker before taking the reservation over", async () => {
        const world = await seed();
        const clientTurnId = randomUUID();
        const reservation = await staleReservation(world, clientTurnId);
        const stranger = await user("user", false);
        const stub = plane();
        await expect(
          start(stub, world, {
            clientTurnId,
            chat: { askedByUserId: stranger },
          }),
        ).rejects.toThrow(
          "Client turn id was already used for different input",
        );
        expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
        await expect(
          prisma.sokoBotTurn.findUniqueOrThrow({
            where: { id: reservation.id },
            select: { status: true, leaseToken: true, askedByUserId: true },
          }),
        ).resolves.toEqual({
          status: "QUEUED",
          leaseToken: "stopped-starter",
          askedByUserId: null,
        });
        // The saved asker's own retry takes it over and runs.
        await expect(
          start(stub, world, { clientTurnId }),
        ).resolves.toMatchObject({ turnId: reservation.id, status: "RUNNING" });
      });
    });

    // Carbon, PR 2 round 3 (Minors 3, 4).
    describe("edges of a reservation and of the admitted read", () => {
      it.each([
        ["without", { kind: "preprod_access_required" }],
        [
          "with",
          { message: "Client turn id was already used on the other Network" },
        ],
      ] as const)(
        "a Mainnet turn of the same key written before the reservation, %s Preprod access: its own answer, not busy",
        async (access, refusal) => {
          const world = await seed();
          const clientTurnId = randomUUID();
          if (access === "without") await world.revoke();
          beforeStart(async () => {
            await prisma.sokoBotTurn.create({
              data: {
                network: "mainnet",
                sokoBotId: world.bot.id,
                requestedByUserId: world.userId,
                workspaceId: world.workspaceId,
                source: "CHAT",
                status: "COMPLETED",
                clientTurnId,
                userMessage: "How is my board doing?",
                capabilityNames: [],
                deadlineAt: new Date(Date.now() + 600_000),
              },
            });
          });
          const stub = plane();
          await expect(
            start(stub, world, { clientTurnId }),
          ).rejects.toMatchObject(refusal);
          expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
        },
      );

      it("reads an admitted turn as admitted when neither control row exists", async () => {
        const world = await seed();
        const turn = await prisma.sokoBotTurn.create({
          data: {
            network: "preprod",
            preprodGeneration: 0,
            sokoBotId: world.bot.id,
            requestedByUserId: world.userId,
            workspaceId: world.workspaceId,
            source: "CHAT",
            status: "RUNNING",
            clientTurnId: randomUUID(),
            userMessage: "How is my board doing?",
            capabilityNames: [],
            deadlineAt: new Date(Date.now() + 600_000),
          },
        });
        await prisma.syncMetadata.deleteMany({
          where: {
            key: {
              in: [control.PREPROD_PAUSE_KEY, control.PREPROD_GENERATION_KEY],
            },
          },
        });
        await expect(
          control.readAdmittedPreprodControl(turn.id),
        ).resolves.toEqual({ state: "paused", generation: 0, admitted: true });
      });

      // Codex Astra, PR 2 round 4 (1): the reviewer's schedule. No pause row
      // to lock is the unreadable control: no stamp, so a raise on another
      // connection can never commit under a stamp already returned.
      it("refuses an admitted turn's stamp when the pause row is missing, as an unreadable control", async () => {
        const world = await seed();
        const turn = await prisma.sokoBotTurn.create({
          data: {
            network: "preprod",
            preprodGeneration: 0,
            sokoBotId: world.bot.id,
            requestedByUserId: world.userId,
            workspaceId: world.workspaceId,
            source: "CHAT",
            status: "RUNNING",
            clientTurnId: randomUUID(),
            userMessage: "How is my board doing?",
            capabilityNames: [],
            deadlineAt: new Date(Date.now() + 600_000),
          },
        });
        await prisma.syncMetadata.deleteMany({
          where: {
            key: {
              in: [control.PREPROD_PAUSE_KEY, control.PREPROD_GENERATION_KEY],
            },
          },
        });
        expectCoreLog(
          "error",
          "Could not read the Preprod pause and generation",
        );
        let operation: Promise<unknown> | undefined;
        const sequence: string[] = [];
        const check = prisma.$transaction(
          async (tx) => {
            const stamp = await control.networkStamp(
              {
                network: "preprod",
                expectedPreprodGeneration: 0,
                admittedTurnId: turn.id,
              },
              tx,
            );
            sequence.push("fence check returned");
            operation = world.raise().then(() => {
              sequence.push("operator committed");
            });
            await lockWaited(operation);
            return stamp;
          },
          { isolationLevel: "Serializable" },
        );
        await expect(check).rejects.toMatchObject({
          kind: "preprod_control_unavailable",
          final: false,
        });
        await operation;
        expect(sequence).toEqual([]);
      });
    });

    describe("who may ask, and where (Carbon 4, 5)", () => {
      it("admits a teammate's Preprod request to an admin's personal bot", async () => {
        await openPreprod();
        // An admin may use Preprod in their personal Workspace without the flag.
        const admin = await user("admin", false);
        const teammate = await user("user", true);
        const { createPersonalWorkspace } = await import(
          "@/helpers/personal-workspace"
        );
        const { id: workspaceId } = await createPersonalWorkspace(admin);
        const bot = await prisma.sokoBot.create({
          data: { userId: admin, workspaceId },
        });
        await wallet.transaction.create({
          data: {
            userId: admin,
            amount: 1_000_000_000_000_000n,
            sourceCreditBucket: {
              create: { userId: admin, amount: 1_000_000_000_000_000n },
            },
          },
        });
        const stub = plane();
        await expect(
          stub.instance.startTurn({
            network: "preprod",
            userId: admin,
            sokoBotId: bot.id,
            workspaceId,
            clientTurnId: randomUUID(),
            message: "A teammate asked: how is the board?",
            chat: { askedByUserId: teammate },
          }),
        ).resolves.toMatchObject({ status: "RUNNING" });
      });

      // Astra, round 2 (4): membership is part of admission. A removed
      // member keeps the Organization's flag and their own role.
      it.each([
        [false, true, "refuses"],
        [true, true, "admits"],
        [true, false, "refuses"],
      ] as const)(
        "with the room's Organization flag %s and the asker a member %s, %s a mention there",
        async (organizationPreprod, member, outcome) => {
          const world = await seed();
          const organization = await prisma.organization.create({
            data: {
              id: randomUUID(),
              slug: `proceed-${randomUUID()}`,
              name: "Room Organization",
              preprodEnabled: organizationPreprod,
            },
          });
          if (member)
            await prisma.member.create({
              data: {
                userId: world.userId,
                organizationId: organization.id,
                role: "member",
              },
            });
          const room = await prisma.chatRoom.create({
            data: {
              name: "Organization room",
              kind: "channel",
              slug: `room-${randomUUID()}`,
              organizationId: organization.id,
              createdByUserId: world.userId,
              userMembers: { create: { userId: world.userId } },
              sokoBotMembers: { create: { sokoBotId: world.bot.id } },
            },
          });
          const message = await prisma.chatRoomMessage.create({
            data: {
              roomId: room.id,
              senderUserId: world.userId,
              content: "@bot please look",
            },
          });
          const mention = await prisma.chatRoomMention.create({
            data: {
              messageId: message.id,
              sokoBotId: world.bot.id,
              status: "sent",
              network: "preprod",
              preprodGeneration: 3,
            },
          });
          const stub = plane();
          const started = start(stub, world, {
            chat: { mentionId: mention.id },
          });
          if (outcome === "admits") {
            await expect(started).resolves.toMatchObject({ status: "RUNNING" });
          } else {
            await expect(started).rejects.toMatchObject({
              kind: "preprod_access_required",
            });
            expect(stub.calls).toEqual({ classify: 0, runtime: 0 });
            await expect(turnsOf(world)).resolves.toEqual([]);
          }
        },
      );
    });

    describe("each Network's own offers and previous reply (Carbon 2)", () => {
      /** A completed chat turn of `network` with an open offer awaiting yes. */
      async function offered(
        world: Fixture,
        network: "mainnet" | "preprod" | null,
        marker: string,
      ) {
        const turn = await prisma.sokoBotTurn.create({
          data: {
            network,
            preprodGeneration: network === "preprod" ? 3 : null,
            sokoBotId: world.bot.id,
            requestedByUserId: world.userId,
            workspaceId: world.workspaceId,
            source: "CHAT",
            status: "COMPLETED",
            clientTurnId: randomUUID(),
            userMessage: "Make a Task for the launch",
            finalAnswer: marker,
            capabilityNames: ["create_task"],
            deadlineAt: new Date(Date.now() + 60_000),
            completedAt: new Date(),
          },
        });
        const intent = await prisma.sokoBotIntent.create({
          data: {
            sokoBotId: world.bot.id,
            workspaceId: world.workspaceId,
            requesterId: world.userId,
            originatingTurnId: turn.id,
            desiredOutcome: "Create the launch Task",
            targetIds: [],
            allowedActions: ["create_task"],
            acceptanceCriteria: [],
            evidenceIds: [],
            state: "AWAITING_CONFIRMATION",
            expiresAt: new Date(Date.now() + 60 * 60_000),
          },
        });
        const decision = await prisma.sokoBotPendingDecision.create({
          data: {
            turnId: turn.id,
            intentId: intent.id,
            workspaceId: world.workspaceId,
            sokoBotId: world.bot.id,
            requestedByUserId: world.userId,
            toolName: "create_task",
            proposal: { name: "Launch" },
            reason: "Fixture",
            expiresAt: new Date(Date.now() + 60 * 60_000),
          },
        });
        const read = async () => ({
          decision: (
            await prisma.sokoBotPendingDecision.findUniqueOrThrow({
              where: { id: decision.id },
              select: { status: true },
            })
          ).status,
          intent: (
            await prisma.sokoBotIntent.findUniqueOrThrow({
              where: { id: intent.id },
              select: { state: true },
            })
          ).state,
        });
        return { turn, intent, decision, read };
      }

      /** Starts a "never mind" chat turn on `network`; what its classifier and packet got. */
      async function cancelOn(world: Fixture, network: "mainnet" | "preprod") {
        const seen: unknown[] = [];
        const stub = plane({
          classify: async (options) => {
            seen.push(options);
          },
          adjust: (result) => ({
            ...result,
            classification: {
              ...result.classification,
              route: "CLARIFY",
              continuation: "CANCEL",
            },
          }),
        });
        const { turnId } = await start(stub, world, {
          network,
          message: "Never mind that, list my agents instead",
        });
        const snapshot = await prisma.sokoBotContextSnapshot.findUniqueOrThrow({
          where: { turnId },
          select: { packet: true },
        });
        const packet = snapshot.packet as {
          pendingDecisions: { id: string }[];
          recentTurns: { id: string }[];
        };
        return {
          classifier: seen[0] as {
            previousReply: unknown;
            pendingIntents: unknown[];
          },
          decisionIds: packet.pendingDecisions.map(({ id }) => id),
          recentTurnIds: packet.recentTurns.map(({ id }) => id),
        };
      }

      it("a Preprod turn's cancel sees and withdraws none of Mainnet's", async () => {
        const world = await seed();
        const mainnet = await offered(world, "mainnet", "MAINNET_MARKER");
        const seen = await cancelOn(world, "preprod");
        expect(seen.classifier).toMatchObject({
          previousReply: null,
          pendingIntents: [],
        });
        expect(seen.decisionIds).not.toContain(mainnet.decision.id);
        expect(seen.recentTurnIds).not.toContain(mainnet.turn.id);
        await expect(mainnet.read()).resolves.toEqual({
          decision: "PENDING",
          intent: "AWAITING_CONFIRMATION",
        });
      });

      it("a Mainnet turn's cancel sees and withdraws none of Preprod's while Preprod is on", async () => {
        const world = await seed();
        const preprod = await offered(world, "preprod", "PREPROD_MARKER");
        const seen = await cancelOn(world, "mainnet");
        expect(seen.classifier).toMatchObject({
          previousReply: null,
          pendingIntents: [],
        });
        expect(seen.decisionIds).not.toContain(preprod.decision.id);
        expect(seen.recentTurnIds).not.toContain(preprod.turn.id);
        await expect(preprod.read()).resolves.toEqual({
          decision: "PENDING",
          intent: "AWAITING_CONFIRMATION",
        });
      });

      it("a legacy turn without a Network is Mainnet's: a Mainnet cancel sees and withdraws its offer", async () => {
        const world = await seed();
        const legacy = await offered(world, null, "LEGACY_MARKER");
        const seen = await cancelOn(world, "mainnet");
        expect(seen.classifier).toMatchObject({
          previousReply: "LEGACY_MARKER",
          pendingIntents: [expect.objectContaining({ id: legacy.intent.id })],
        });
        expect(seen.decisionIds).toContain(legacy.decision.id);
        expect(seen.recentTurnIds).toContain(legacy.turn.id);
        await expect(legacy.read()).resolves.toEqual({
          decision: "REJECTED",
          intent: "CANCELLED",
        });
      });
    });

    describe("a duplicate found after a lost race (Astra, additional)", () => {
      it("never answers a direct Mainnet start with a raced Preprod turn", async () => {
        const world = await seed();
        const clientTurnId = randomUUID();
        const message = "How is my board doing?";
        const stub = plane({
          // Another request saves a Preprod turn under the same key meanwhile.
          classify: async () => {
            await prisma.sokoBotTurn.create({
              data: {
                network: "preprod",
                preprodGeneration: 3,
                sokoBotId: world.bot.id,
                requestedByUserId: world.userId,
                workspaceId: world.workspaceId,
                source: "CHAT",
                status: "COMPLETED",
                clientTurnId,
                userMessage: message,
                capabilityNames: [],
                deadlineAt: new Date(Date.now() + 60_000),
              },
            });
          },
        });
        await expect(
          start(stub, world, { network: "mainnet", clientTurnId, message }),
        ).rejects.toThrow(
          "Client turn id was already used on the other Network",
        );
        expect(stub.calls.runtime).toBe(0);
      });
    });

    describe("tool dispatch (Astra 3, Carbon 3)", () => {
      async function runningTurn(world: Fixture, capabilityNames: string[]) {
        const future = new Date(Date.now() + 60_000);
        const sessionId = `session-${randomUUID()}`;
        const turn = await prisma.sokoBotTurn.create({
          data: {
            network: "preprod",
            preprodGeneration: 3,
            sokoBotId: world.bot.id,
            requestedByUserId: world.userId,
            workspaceId: world.workspaceId,
            source: "CHAT",
            status: "RUNNING",
            clientTurnId: randomUUID(),
            userMessage: "Forged grant",
            // A forged or replayed row: Preprod's list decides, not this.
            capabilityNames,
            eveSessionId: sessionId,
            deadlineAt: future,
            leaseExpiresAt: future,
            contextSnapshot: {
              create: {
                generatedAt: new Date(),
                schemaVersion: 1,
                hash: "fixture",
                packet: {
                  memory: { version: 0 },
                  trigger: { askedBy: { kind: "OWNER" } },
                },
                byteSize: 0,
                tokenEstimate: 0,
                counts: {},
                omissions: {},
              },
            },
          },
        });
        return {
          turn,
          claims: { turnId: turn.id, sessionId, expiresAt: future.getTime() },
        };
      }

      it("refuses forged sandbox and Core tools and writes nothing", async () => {
        const world = await seed();
        const { turn, claims } = await runningTurn(world, [
          "bash",
          "upload_file",
          "workspace_import_file",
          "create_task",
          "update_plan",
          "read_memory",
        ]);
        const sandbox = await import("./soko-bot-sandbox-turn.service");
        await expect(
          sandbox.recordSandboxAction(claims, {
            name: "bash",
            toolCallId: "forged-bash",
            toolInput: { command: "ls" },
          }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(
          sandbox.grantSandboxUpload(claims, {
            filename: "leak.pdf",
            size: 10,
          }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(
          sandbox.sandboxFileSource(claims, randomUUID()),
        ).rejects.toMatchObject({ status: 403 });
        const { sokoBotRuntimeService } = await import(
          "./soko-bot-runtime.service"
        );
        for (const capability of ["create_task", "update_plan"] as const)
          await expect(
            sokoBotRuntimeService.executeTool({
              sessionId: claims.sessionId,
              turnId: turn.id,
              toolCallId: `forged-${capability}`,
              capability,
              input: { name: "Forged" },
            }),
          ).rejects.toThrow("Capability is not available on Preprod");
        await expect(
          prisma.sokoBotToolCall.count({ where: { turnId: turn.id } }),
        ).resolves.toBe(0);
        await expect(
          prisma.sokoBotRuntimeEvent.count({ where: { turnId: turn.id } }),
        ).resolves.toBe(0);
        await expect(
          prisma.task.count({ where: { workspaceId: world.workspaceId } }),
        ).resolves.toBe(0);
      });

      it.each([
        ["pause", "RUNNING"],
        ["revoke", "RUNNING"],
        ["raise", "FAILED"],
      ] as const)(
        "after a %s the admitted turn's next tool call (the turn then is %s)",
        async (operator, status) => {
          const world = await seed();
          const { turn, claims } = await runningTurn(world, ["read_memory"]);
          await world[operator]();
          const { sokoBotRuntimeService } = await import(
            "./soko-bot-runtime.service"
          );
          const call = sokoBotRuntimeService.executeTool({
            sessionId: claims.sessionId,
            turnId: turn.id,
            toolCallId: "read",
            capability: "read_memory",
            input: {},
          });
          // Only a raise ends an admitted turn; a pause or a revoke runs it.
          if (operator === "raise")
            await expect(call).rejects.toMatchObject({ kind: KIND.raise });
          else await expect(call).resolves.toBeDefined();
          await expect(
            prisma.sokoBotTurn.findUniqueOrThrow({
              where: { id: turn.id },
              select: { status: true },
            }),
          ).resolves.toEqual({ status });
          await expect(usageOf(world)).resolves.toBe(0);
        },
      );
    });

    // Astra, PR 2 round 2 (2): the sandbox's answer reaches settlement
    // through its real completion callback and the completion reconciler; a
    // pause at either is no reason to strand an admitted, answered turn.
    describe("the sandbox's completion (Astra, round 2: 2)", () => {
      it.each([
        "open",
        "a pause before the completion callback",
        "a pause before the completion reconciler",
      ] as const)(
        "%s: the answered turn is settled and charged once",
        async (moment) => {
          const { expectCoreLog } = await import("@/test/core-log");
          // The fixture's model makes no claim check possible.
          expectCoreLog(
            "warn",
            "Could not check a Soko Bot reply for unconfirmed claims",
            2,
          );
          expectCoreLog(
            "warn",
            "Showed a Soko Bot reply its claim check could not check",
          );
          const world = await seed();
          const started = await start(plane(), world);
          const { RuntimeEventLog, announceTurn } = await import(
            "@/lib/soko-bot/turn-loop"
          );
          await announceTurn(
            new RuntimeEventLog(started.turnId, started.sessionId),
            "How is my board doing?",
          );
          await prisma.sokoBotTurn.update({
            where: { id: started.turnId },
            data: {
              costUsdMicros: 10_000n,
              usage: { inputTokens: 10, outputTokens: 4 },
            },
          });
          if (moment === "a pause before the completion callback")
            await world.pause();
          const sandboxRuntime = await import(
            "@/lib/soko-bot/sandbox/sandbox-runtime"
          );
          const { SandboxSokoBotRuntime } = sandboxRuntime;
          // No VM in this fixture: its stop is the only thing faked.
          const stopSandbox = vi
            .spyOn(sandboxRuntime, "stopTurnSandbox")
            .mockResolvedValue();
          onTestFinished(() => stopSandbox.mockRestore());
          const { sokoBotControlPlane } = await import(
            "./soko-bot-control-plane.service"
          );
          const sandboxPlane = new ControlPlane(new SandboxSokoBotRuntime());
          const reconciler = vi
            .spyOn(sokoBotControlPlane, "reconcileRuntimeCompletion")
            .mockImplementation(async (...args) => {
              if (moment === "a pause before the completion reconciler")
                await world.pause();
              return sandboxPlane.reconcileRuntimeCompletion(...args);
            });
          onTestFinished(() => reconciler.mockRestore());
          const { completeSandboxTurn } = await import(
            "./soko-bot-sandbox-turn.service"
          );
          await completeSandboxTurn(
            {
              turnId: started.turnId,
              sessionId: started.sessionId,
              expiresAt: Date.now() + 60_000,
              reconciliationLeaseToken: started.reconciliationLeaseToken,
            },
            { text: "Hello.", finishReason: "stop" },
          );
          await expect(
            prisma.sokoBotTurn.findUniqueOrThrow({
              where: { id: started.turnId },
              select: { status: true, errorKind: true },
            }),
          ).resolves.toEqual({ status: "COMPLETED", errorKind: null });
          await expect(usageOf(world)).resolves.toBe(1);
        },
        COLD_IMPORT_TIMEOUT_MS,
      );
    });

    describe("settlement and the reply (Astra 4)", () => {
      /** A mention turn whose model answered and cost 10,000 µ$. */
      async function answered(
        world: Fixture,
        network: "preprod" | "mainnet" = "preprod",
      ) {
        const room = await prisma.chatRoom.create({
          data: {
            name: "Reply room",
            kind: "direct",
            directKey: `proceed:${randomUUID()}`,
            createdByUserId: world.userId,
            userMembers: { create: { userId: world.userId } },
            sokoBotMembers: { create: { sokoBotId: world.bot.id } },
          },
        });
        const asked = await prisma.chatRoomMessage.create({
          data: {
            roomId: room.id,
            senderUserId: world.userId,
            content: "@bot how is it going?",
          },
        });
        const reply = await prisma.chatRoomMessage.create({
          data: {
            roomId: room.id,
            senderSokoBotId: world.bot.id,
            content: "",
            metadata: { streaming: true },
          },
        });
        const mention = await prisma.chatRoomMention.create({
          data: {
            messageId: asked.id,
            sokoBotId: world.bot.id,
            status: "sent",
            responseMessageId: reply.id,
            network,
            preprodGeneration: network === "preprod" ? 3 : null,
          },
        });
        const future = new Date(Date.now() + 60_000);
        const turn = await prisma.sokoBotTurn.create({
          data: {
            network,
            preprodGeneration: network === "preprod" ? 3 : null,
            sokoBotId: world.bot.id,
            requestedByUserId: world.userId,
            workspaceId: world.workspaceId,
            source: "CHAT",
            status: "RUNNING",
            contextSnapshot: ownerTurnSnapshot(),
            clientTurnId: `chat:${mention.id}`,
            userMessage: "how is it going?",
            capabilityNames: ["read_memory"],
            chatMentionId: mention.id,
            chatResponseMessageId: reply.id,
            destinationRoomId: room.id,
            destinationAudience: {
              userIds: [world.userId],
              coworkerIds: [],
              botIds: [world.bot.id],
            },
            finalAnswer: "All good.",
            costUsdMicros: 10_000n,
            startedAt: new Date(),
            deadlineAt: future,
            leaseToken: "lease",
            leaseExpiresAt: future,
          },
        });
        const settle = (status: "COMPLETED" | "FAILED" = "COMPLETED") =>
          new ControlPlane()["settleTurn"]({
            turnId: turn.id,
            status,
            ...(status === "FAILED" ? { errorKind: "runtime_failed" } : {}),
            leaseToken: "lease",
          });
        const deliver = async () => {
          const { deliverSokoBotTurnOutbox } = await import(
            "./soko-bot-delivery.service"
          );
          // Settlement hands its delivery to `waitUntil`: let it finish first.
          const { waitUntil } = await import("@vercel/functions");
          await Promise.allSettled(
            vi.mocked(waitUntil).mock.calls.map(([work]) => work),
          );
          await deliverSokoBotTurnOutbox(turn.id);
        };
        const read = async () => ({
          turn: await prisma.sokoBotTurn.findUniqueOrThrow({
            where: { id: turn.id },
            select: { status: true, errorKind: true, finalAnswer: true },
          }),
          reply: await prisma.chatRoomMessage.findUniqueOrThrow({
            where: { id: reply.id },
            select: { content: true, metadata: true, deletedAt: true },
          }),
          mention: await prisma.chatRoomMention.findUniqueOrThrow({
            where: { id: mention.id },
            select: { status: true, error: true },
          }),
          deliveries: await prisma.sokoBotDelivery.findMany({
            where: { turnId: turn.id },
            select: { status: true, reason: true },
          }),
          usage: await usageOf(world),
          debits: await wallet.transaction.count({
            where: { userId: world.userId, amount: { lt: 0n } },
          }),
        });
        return { turn, settle, deliver, read };
      }

      it("a pause after the model answered keeps the answer and charges it once", async () => {
        const world = await seed();
        const turn = await answered(world);
        await world.pause();
        await expect(turn.settle()).resolves.toBe(true);
        await turn.deliver();
        const once = await turn.read();
        expect(once).toMatchObject({
          turn: {
            status: "COMPLETED",
            errorKind: null,
            finalAnswer: "All good.",
          },
          reply: {
            content: "All good.",
            metadata: expect.objectContaining({
              soko_bot: expect.objectContaining({ network: "preprod" }),
            }),
            deletedAt: null,
          },
          mention: { status: "responded" },
          usage: 1,
          debits: 1,
        });
        // A retry, a resume after reopening and a second delivery add nothing.
        await expect(turn.settle()).resolves.toBe(false);
        await openPreprod();
        await expect(turn.settle()).resolves.toBe(false);
        await turn.deliver();
        await expect(turn.read()).resolves.toEqual(once);
      });

      it("a revoke after the model answered keeps the answer and charges it once", async () => {
        const world = await seed();
        const turn = await answered(world);
        await world.revoke();
        await expect(turn.settle()).resolves.toBe(true);
        await turn.deliver();
        await expect(turn.read()).resolves.toMatchObject({
          turn: { status: "COMPLETED", errorKind: null },
          reply: { content: "All good.", deletedAt: null },
          mention: { status: "responded" },
          usage: 1,
          debits: 1,
        });
      });

      // Astra, PR 2 round 4 (1): no pause row to lock settles as an
      // unreadable control does, not under generation 0 without the fence.
      it("settles an answered turn with no pause row as with an unreadable control", async () => {
        expectCoreLog(
          "error",
          "Could not read the Preprod pause and generation",
          2,
        );
        const settledWith = async (breakControl: () => Promise<unknown>) => {
          const turn = await answered(await seed());
          await breakControl();
          const settled = await turn.settle().catch((error) => error);
          await turn.deliver();
          const {
            turn: row,
            reply,
            mention,
            deliveries,
            usage,
            debits,
          } = await turn.read();
          return {
            settled,
            row,
            reply: { content: reply.content, deletedAt: reply.deletedAt },
            mention,
            deliveries,
            usage,
            debits,
          };
        };
        const unreadable = await settledWith(() =>
          prisma.syncMetadata.update({
            where: { key: control.PREPROD_GENERATION_KEY },
            data: { cursorId: "invalid" },
          }),
        );
        const missing = await settledWith(() =>
          prisma.syncMetadata.deleteMany({
            where: { key: control.PREPROD_PAUSE_KEY },
          }),
        );
        expect(missing).toEqual(unreadable);
        expect(missing).toMatchObject({ usage: 0, debits: 0 });
      });

      // Astra, PR 2 round 3 (1): the reviewer's two-connection schedule.
      // Settlement has read generation 3 and charged; the real raise runs on
      // another connection. It waits for settlement's fence, so settlement
      // commits first and its charge stands.
      it("a raise that starts after settlement read its generation commits after settlement", async () => {
        const world = await seed();
        const turn = await answered(world);
        let raiseCommitted = false;
        let atCharge: string | undefined;
        let raised: Promise<void> | undefined;
        fixture.charged = async () => {
          fixture.charged = undefined;
          raised = world.raise().then(() => {
            raiseCommitted = true;
          });
          await lockWaited(raised);
          // Settlement goes on to its commit from here.
          atCharge = raiseCommitted ? "raise committed" : "raise waits";
        };
        onTestFinished(() => {
          fixture.charged = undefined;
        });
        await expect(turn.settle()).resolves.toBe(true);
        await raised;
        expect(atCharge).toBe("raise waits");
        await expect(control.readPreprodControl()).resolves.toEqual({
          state: "open",
          generation: 4,
        });
        await turn.deliver();
        await expect(turn.read()).resolves.toMatchObject({
          turn: { status: "COMPLETED", errorKind: null },
          reply: { content: "All good.", deletedAt: null },
          usage: 1,
          debits: 1,
        });
      });

      // The other order: the operator's raise holds the fence first.
      it("a raise holding the fence before settlement makes it wait, then fail stale with no charge", async () => {
        const world = await seed();
        const turn = await answered(world);
        const { Client } = await import("pg");
        const operator = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await operator.connect();
        onTestFinished(() => operator.end());
        const shared = process.env.DATABASE_SCHEMA_SHARED ?? "public";
        await operator.query("BEGIN");
        await operator.query(
          `UPDATE "${shared}"."sync_metadata" SET "cursorId" = "cursorId" WHERE "key" = $1`,
          [control.PREPROD_PAUSE_KEY],
        );
        await operator.query(
          `UPDATE "${shared}"."sync_metadata" SET "cursorId" = '4' WHERE "key" = $1`,
          [control.PREPROD_GENERATION_KEY],
        );
        const settled = turn.settle();
        await lockWaited(settled);
        await operator.query("COMMIT");
        await expect(settled).resolves.toBe(true);
        await turn.deliver();
        await expect(turn.read()).resolves.toMatchObject({
          turn: { status: "FAILED", errorKind: KIND.raise },
          reply: {
            content: "",
            metadata: expect.objectContaining({ mention_failed: true }),
          },
          mention: { status: "failed" },
          usage: 0,
          debits: 0,
        });
      });

      it.each(["raise"] as const)(
        "a %s after the model answered publishes nothing and charges nothing",
        async (operator) => {
          const world = await seed();
          const turn = await answered(world);
          await world[operator]();
          await expect(turn.settle()).resolves.toBe(true);
          await turn.deliver();
          const stale = await turn.read();
          expect(stale).toMatchObject({
            turn: { status: "FAILED", errorKind: KIND[operator] },
            reply: {
              content: "",
              metadata: expect.objectContaining({ mention_failed: true }),
            },
            mention: { status: "failed" },
            usage: 0,
            debits: 0,
          });
          // Carbon, PR 2 round 3 (1): the room's placeholder ends as a failed
          // Mainnet turn's does (origin/main's outbox), tagged Preprod; the
          // answer itself is never published.
          const twin = await answered(await seed(), "mainnet");
          await expect(twin.settle("FAILED")).resolves.toBe(true);
          await twin.deliver();
          const failed = await twin.read();
          const shape = ({ reply, mention, deliveries }: typeof failed) => {
            const { soko_bot, ...metadata } = reply.metadata as Record<
              string,
              unknown
            >;
            return {
              content: reply.content,
              deletedAt: reply.deletedAt,
              metadata: Object.keys(metadata).sort(),
              sokoBot: Object.keys(soko_bot as object).sort(),
              failure: metadata.mention_failure,
              mention,
              deliveries,
            };
          };
          const mainnetShape = shape(failed);
          expect(shape(stale)).toEqual({
            ...mainnetShape,
            sokoBot: [...mainnetShape.sokoBot, "network"].sort(),
          });
        },
      );

      // Settlement decided: delivery makes no second decision. A raise here
      // leaves a paid Preprod output of the old generation, as every other
      // one, for the reset (ticket 41) to wipe; the debit stays.
      it.each(["raise", "revoke"] as const)(
        "a %s between settlement and the reply: the settled answer is delivered, tagged Preprod; the charge stays",
        async (operator) => {
          const world = await seed();
          const turn = await answered(world);
          // Settlement's own immediate delivery waits until after the change.
          const delivery = await import("./soko-bot-delivery.service");
          const immediate = vi
            .spyOn(delivery, "deliverSokoBotTurnOutbox")
            .mockImplementationOnce(async () => undefined);
          onTestFinished(() => immediate.mockRestore());
          await expect(turn.settle()).resolves.toBe(true);
          await world[operator]();
          await turn.deliver();
          expect(immediate).toHaveBeenCalledTimes(2);
          await expect(turn.read()).resolves.toMatchObject({
            turn: { status: "COMPLETED" },
            reply: {
              content: "All good.",
              metadata: expect.objectContaining({
                soko_bot: expect.objectContaining({ network: "preprod" }),
              }),
              deletedAt: null,
            },
            mention: { status: "responded" },
            usage: 1,
            debits: 1,
          });
        },
      );
    });

    it.runIf(HOLD)(
      "keeps a live classifier's reservation from a same-key retry after 45 seconds",
      async () => {
        const world = await seed();
        const clientTurnId = randomUUID();
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        let entered!: () => void;
        const classifying = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const stub = plane({
          classify: async () => {
            if (stub.calls.classify > 1) return;
            entered();
            await held;
          },
        });
        const first = start(stub, world, { clientTurnId });
        await classifying;
        const [reserved] = await turnsOf(world);
        const reservedAt = (
          await prisma.sokoBotTurn.findUniqueOrThrow({
            where: { id: reserved?.id },
            select: { reconcilerHeartbeatAt: true },
          })
        ).reconcilerHeartbeatAt;
        await new Promise((resolve) => setTimeout(resolve, 46_250));
        const heartbeat = (
          await prisma.sokoBotTurn.findUniqueOrThrow({
            where: { id: reserved?.id },
            select: { reconcilerHeartbeatAt: true },
          })
        ).reconcilerHeartbeatAt;
        expect(heartbeat?.getTime()).toBeGreaterThan(
          reservedAt?.getTime() ?? 0,
        );
        await expect(start(stub, world, { clientTurnId })).rejects.toThrow(
          "Soko Bot is already working",
        );
        release();
        await expect(first).resolves.toMatchObject({
          turnId: reserved?.id,
          status: "RUNNING",
        });
        expect(stub.calls).toEqual({ classify: 1, runtime: 1 });
      },
      120_000,
    );
  },
);
