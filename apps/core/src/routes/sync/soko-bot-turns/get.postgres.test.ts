import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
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
import { getEnv } from "@/config/env";
import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import mountGetSokoBotTurnsSync from "@/routes/sync/soko-bot-turns/get";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

const LOCK_KEY = "soko-bot-turns-sync";
const FOREIGN_DECISIONS_LOCK_KEY = "preprod:soko-bot-foreign-decisions-sync";
const FOREIGN_DECISIONS_CURSOR_KEY = "preprod:soko-bot-foreign-decisions-sync";
const OPEN_GENERATION = 7;
const STALE_GENERATION = 6;
const PREPROD_SHARE = 5;

const flag = vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod") {
    process.env.NETWORK_PREPROD_ENABLED = "true";
  }
  return { on: false };
});

const waitUntilStore = await vi.hoisted(async () => {
  const { AsyncLocalStorage: Store } = await import("node:async_hooks");
  return new Store<Promise<unknown>[]>();
});

vi.mock("@vercel/functions", async (original) => ({
  ...(await original<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn((promise: Promise<unknown>) => {
    waitUntilStore.getStore()?.push(promise);
  }),
}));

vi.mock("@sentry/node", async (original) => ({
  ...(await original<typeof import("@sentry/node")>()),
  captureCheckIn: vi.fn(() => "check-in-id"),
  flush: vi.fn(async () => true),
}));

vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => flag.on,
    networksThatAreOn: () => (flag.on ? network.NETWORKS : ["mainnet"]),
    requireNetworkOn: (value: unknown) =>
      flag.on ? network.requireNetwork(value) : network.requireNetworkOn(value),
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const inspectStatements = networkStatementInspector();

describe.runIf(enabled)(
  "GET /sync/soko-bot-turns network ordering and bounds",
  () => {
    let adminDb: Client;
    let observerDb: Client;
    let lockerDb: Client;
    let cleanups: Array<() => Promise<unknown>> = [];

    const schemas = testSchemaNames();
    const sharedSchema = `"${schemas.DATABASE_SCHEMA_SHARED}"`;

    beforeAll(async () => {
      adminDb = new Client({ connectionString: process.env.DATABASE_URL });
      observerDb = new Client({ connectionString: process.env.DATABASE_URL });
      lockerDb = new Client({ connectionString: process.env.DATABASE_URL });
      await adminDb.connect();
      await observerDb.connect();
      await lockerDb.connect();
    }, 30_000);

    beforeEach(async () => {
      cleanups = [];
      flag.on = false;
      await prisma.lock.deleteMany({
        where: { key: { in: [LOCK_KEY, FOREIGN_DECISIONS_LOCK_KEY] } },
      });
      await prisma.syncMetadata.deleteMany({
        where: {
          key: {
            in: [
              PREPROD_PAUSE_KEY,
              PREPROD_GENERATION_KEY,
              FOREIGN_DECISIONS_CURSOR_KEY,
            ],
          },
        },
      });
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      await lockerDb.query("ROLLBACK").catch(() => undefined);
      for (const cleanup of cleanups.reverse()) {
        await cleanup();
      }
      await prisma.lock.deleteMany({
        where: { key: { in: [LOCK_KEY, FOREIGN_DECISIONS_LOCK_KEY] } },
      });
      await prisma.syncMetadata.deleteMany({
        where: {
          key: {
            in: [
              PREPROD_PAUSE_KEY,
              PREPROD_GENERATION_KEY,
              FOREIGN_DECISIONS_CURSOR_KEY,
            ],
          },
        },
      });
    }, 30_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      try {
        await prisma.lock.deleteMany({
          where: { key: { in: [LOCK_KEY, FOREIGN_DECISIONS_LOCK_KEY] } },
        });
        await prisma.syncMetadata.deleteMany({
          where: {
            key: {
              in: [
                PREPROD_PAUSE_KEY,
                PREPROD_GENERATION_KEY,
                FOREIGN_DECISIONS_CURSOR_KEY,
              ],
            },
          },
        });
      } finally {
        await lockerDb?.end();
        await observerDb?.end();
        await adminDb?.end();
        await prisma.$disconnect();
      }
    }, 30_000);

    async function setPreprodControl(pause: string, generation: number) {
      for (const [key, cursorId] of [
        [PREPROD_PAUSE_KEY, pause],
        [PREPROD_GENERATION_KEY, String(generation)],
      ] as const) {
        await adminDb.query(
          `INSERT INTO ${sharedSchema}."sync_metadata" (id, key, "cursorId", "lastSyncedAt", "updatedAt")
         VALUES ($1, $2, $3, now(), now())
         ON CONFLICT (key) DO UPDATE SET "cursorId" = EXCLUDED."cursorId", "updatedAt" = now()`,
          [uuidv7(), key, cursorId],
        );
      }
    }

    async function createBotFixture(network: "mainnet" | "preprod") {
      const userId = randomUUID();
      const workspaceId = uuidv7();
      await prisma.user.create({
        data: {
          id: userId,
          name: "Turns sync fixture owner",
          email: `${userId}@example.test`,
          emailVerified: true,
          preprodEnabled: network === "preprod",
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: workspaceId } },
        },
      });
      const bot = await prisma.sokoBot.create({
        data: {
          userId,
          workspaceId,
          status: "RUNNING",
        },
      });
      cleanups.push(async () => {
        const scopes = onSplitLayout
          ? [createNetworkScope("mainnet"), createNetworkScope("preprod")]
          : [createNetworkScope("mainnet")];
        for (const { networkDb } of scopes) {
          await networkDb.sokoBotUsage.deleteMany({ where: { userId } });
          await networkDb.creditConsumption.deleteMany({
            where: { bucket: { userId } },
          });
          await networkDb.creditBucket.deleteMany({ where: { userId } });
          await networkDb.transaction.deleteMany({ where: { userId } });
        }
        await prisma.sokoBotDelivery.deleteMany({
          where: { turn: { sokoBotId: bot.id } },
        });
        await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: bot.id } });
        await prisma.sokoBot.deleteMany({ where: { id: bot.id } });
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      });
      return { userId, workspaceId, botId: bot.id };
    }

    async function createStaleRunningTurns(input: {
      botId: string;
      workspaceId: string;
      userId: string;
      network: "mainnet" | "preprod";
      preprodGeneration: number | null;
      count: number;
      heartbeatBaseMs: number;
      idPrefix: string;
    }) {
      const future = new Date(Date.now() + 3_600_000);
      const created: string[] = [];
      for (let index = 0; index < input.count; index += 1) {
        const id = `${input.idPrefix}-0000-7000-8000-${String(index + 1).padStart(12, "0")}`;
        created.push(id);
        await prisma.sokoBotTurn.create({
          data: {
            id,
            network: input.network,
            preprodGeneration: input.preprodGeneration,
            sokoBotId: input.botId,
            workspaceId: input.workspaceId,
            requestedByUserId: input.userId,
            source: "CHAT",
            status: "RUNNING",
            clientTurnId: `turn:${id}`,
            userMessage: `Stale turn ${index + 1}`,
            capabilityNames: [],
            eveSessionId: `session:${id}`,
            leaseToken: "stale-initial",
            leaseExpiresAt: new Date(input.heartbeatBaseMs + index * 1_000),
            reconcilerHeartbeatAt: new Date(
              input.heartbeatBaseMs + index * 1_000,
            ),
            deadlineAt: future,
          },
        });
      }
      return created;
    }

    async function runTurnsTick() {
      const app = new Hono();
      const syncRouter = new Hono();
      mountGetSokoBotTurnsSync(syncRouter);
      app.route("/sync", syncRouter);

      const background: Promise<unknown>[] = [];
      const response = await waitUntilStore.run(background, async () => {
        const res = await app.request("http://localhost/sync/soko-bot-turns", {
          headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` },
        });
        let cursor = 0;
        while (cursor < background.length) {
          const slice = background.slice(cursor);
          cursor = background.length;
          await Promise.all(slice);
        }
        return res;
      });
      const event = coreLogEvents().find(
        (entry) =>
          entry.operation === "cron_sync" &&
          (entry.sync as { lockKey?: string } | undefined)?.lockKey ===
            LOCK_KEY,
      );
      return { response, event };
    }

    it("claims and expires Mainnet turns while Preprod is off without reading Preprod control or Preprod tables", async () => {
      const mainOwner = await createBotFixture("mainnet");
      const future = new Date(Date.now() + 3_600_000);
      const past = new Date(Date.now() - 120_000);

      const overdueMain = await prisma.sokoBotTurn.create({
        data: {
          network: "mainnet",
          sokoBotId: mainOwner.botId,
          workspaceId: mainOwner.workspaceId,
          requestedByUserId: mainOwner.userId,
          source: "CHAT",
          status: "RUNNING",
          clientTurnId: randomUUID(),
          userMessage: "Overdue Mainnet turn",
          capabilityNames: [],
          leaseToken: "stale-initial",
          leaseExpiresAt: past,
          reconcilerHeartbeatAt: past,
          deadlineAt: past,
        },
      });
      const staleMain = await prisma.sokoBotTurn.create({
        data: {
          network: "mainnet",
          sokoBotId: mainOwner.botId,
          workspaceId: mainOwner.workspaceId,
          requestedByUserId: mainOwner.userId,
          source: "CHAT",
          status: "RUNNING",
          clientTurnId: randomUUID(),
          userMessage: "Stale Mainnet turn",
          capabilityNames: [],
          eveSessionId: `session:${randomUUID()}`,
          leaseToken: "stale-initial",
          leaseExpiresAt: past,
          reconcilerHeartbeatAt: past,
          deadlineAt: future,
        },
      });

      let preprodStaleId: string | undefined;
      if (onSplitLayout) {
        await setPreprodControl("open", OPEN_GENERATION);
        const preOwner = await createBotFixture("preprod");
        const [created] = await createStaleRunningTurns({
          botId: preOwner.botId,
          workspaceId: preOwner.workspaceId,
          userId: preOwner.userId,
          network: "preprod",
          preprodGeneration: OPEN_GENERATION,
          count: 1,
          heartbeatBaseMs: Date.parse("2020-01-01T00:00:00Z"),
          idPrefix: "01900000",
        });
        preprodStaleId = created;
      }

      flag.on = false;
      const reconciled: string[] = [];
      vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
        async (turnId) => {
          reconciled.push(turnId);
        },
      );

      const recorder = recordStatements();
      let tickResult: Awaited<ReturnType<typeof runTurnsTick>>;
      try {
        tickResult = await runTurnsTick();
      } finally {
        recorder.restore();
      }

      expect(tickResult.response.status).toBe(200);
      expect(tickResult.event).toMatchObject({
        sync: { lockKey: LOCK_KEY, outcome: "completed", lock: "released" },
        result: {
          claimed: 1,
          reconciled: 1,
          expired: 1,
          interrupted: 0,
        },
      });
      expect(reconciled).toEqual([staleMain.id]);
      expect(
        await prisma.sokoBotTurn.findUniqueOrThrow({
          where: { id: overdueMain.id },
          select: { status: true, errorKind: true },
        }),
      ).toEqual({ status: "FAILED", errorKind: "turn_deadline_exceeded" });

      expect(recorder.statements.flat()).not.toContain(PREPROD_PAUSE_KEY);
      expect(recorder.statements.flat()).not.toContain(PREPROD_GENERATION_KEY);
      await inspectStatements(recorder, "mainnet");

      if (preprodStaleId) {
        expect(
          await prisma.sokoBotTurn.findUniqueOrThrow({
            where: { id: preprodStaleId },
            select: { status: true, leaseToken: true },
          }),
        ).toEqual({ status: "RUNNING", leaseToken: "stale-initial" });
      }
    }, 30_000);

    describe.runIf(onSplitLayout)(
      "with Preprod enabled on the split layout",
      () => {
        it("claims Mainnet's full batch of 20 before any Preprod query runs, then claims at most the Preprod share", async () => {
          flag.on = true;
          await setPreprodControl("open", OPEN_GENERATION);

          const preOwner = await createBotFixture("preprod");
          const mainOwner = await createBotFixture("mainnet");

          // Preprod turns have older heartbeats and lower IDs so a mixed query would pick Preprod first.
          const preprodIds = await createStaleRunningTurns({
            botId: preOwner.botId,
            workspaceId: preOwner.workspaceId,
            userId: preOwner.userId,
            network: "preprod",
            preprodGeneration: OPEN_GENERATION,
            count: 25,
            heartbeatBaseMs: Date.parse("2020-01-01T00:00:00Z"),
            idPrefix: "01910001",
          });
          const mainnetIds = await createStaleRunningTurns({
            botId: mainOwner.botId,
            workspaceId: mainOwner.workspaceId,
            userId: mainOwner.userId,
            network: "mainnet",
            preprodGeneration: null,
            count: 25,
            heartbeatBaseMs: Date.parse("2020-01-02T00:00:00Z"),
            idPrefix: "01920002",
          });

          const reconciledIds: string[] = [];
          vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
            async (turnId) => {
              reconciledIds.push(turnId);
            },
          );

          let mainnetClaimedAtFirstPreprodQuery: string[] | undefined;
          let preprodClaimedAtFirstPreprodQuery: string[] | undefined;
          const realQuery = Client.prototype.query;
          const querySpy = vi
            .spyOn(Client.prototype, "query")
            .mockImplementation(function (this: Client, ...args: unknown[]) {
              if (
                this === adminDb ||
                this === observerDb ||
                this === lockerDb
              ) {
                return realQuery.apply(this, args as never);
              }
              const [first, second] = args as [unknown, unknown];
              const text =
                typeof first === "string"
                  ? first
                  : ((first as { text?: string } | undefined)?.text ?? "");
              const values =
                typeof first === "object" && first !== null && "values" in first
                  ? (first as { values?: unknown[] }).values
                  : second;
              const flatValues = Array.isArray(values) ? values.flat() : [];
              const touchesPreprod =
                flatValues.includes("preprod") ||
                flatValues.includes(PREPROD_PAUSE_KEY) ||
                flatValues.includes(PREPROD_GENERATION_KEY) ||
                text.includes(`"${schemas.DATABASE_SCHEMA_PREPROD}"`);

              if (
                touchesPreprod &&
                mainnetClaimedAtFirstPreprodQuery === undefined
              ) {
                return (async () => {
                  const mainClaimed = await observerDb.query<{ id: string }>(
                    `SELECT id FROM ${sharedSchema}."soko_bot_turn"
                 WHERE id = ANY($1::uuid[]) AND "leaseToken" <> 'stale-initial'
                 ORDER BY id ASC`,
                    [mainnetIds],
                  );
                  const preClaimed = await observerDb.query<{ id: string }>(
                    `SELECT id FROM ${sharedSchema}."soko_bot_turn"
                 WHERE id = ANY($1::uuid[]) AND "leaseToken" <> 'stale-initial'
                 ORDER BY id ASC`,
                    [preprodIds],
                  );
                  mainnetClaimedAtFirstPreprodQuery = mainClaimed.rows.map(
                    (r) => r.id,
                  );
                  preprodClaimedAtFirstPreprodQuery = preClaimed.rows.map(
                    (r) => r.id,
                  );
                  return realQuery.apply(this, args as never);
                })() as never;
              }
              return realQuery.apply(this, args as never);
            });

          let tickResult: Awaited<ReturnType<typeof runTurnsTick>>;
          try {
            tickResult = await runTurnsTick();
          } finally {
            querySpy.mockRestore();
          }

          expect(tickResult.response.status).toBe(200);
          expect(mainnetClaimedAtFirstPreprodQuery).toEqual(
            mainnetIds.slice(0, 20),
          );
          expect(preprodClaimedAtFirstPreprodQuery).toEqual([]);

          const reconciledMainnet = reconciledIds.filter((id) =>
            mainnetIds.includes(id),
          );
          const reconciledPreprod = reconciledIds.filter((id) =>
            preprodIds.includes(id),
          );
          expect(reconciledMainnet).toEqual(mainnetIds.slice(0, 20));
          expect(reconciledPreprod.length).toBeGreaterThan(0);
          expect(reconciledPreprod.length).toBeLessThanOrEqual(PREPROD_SHARE);
          expect(reconciledPreprod).toEqual(preprodIds.slice(0, PREPROD_SHARE));

          expect(tickResult.event).toMatchObject({
            sync: { lockKey: LOCK_KEY, outcome: "completed", lock: "released" },
            result: {
              claimed: 20 + reconciledPreprod.length,
              reconciled: 20 + reconciledPreprod.length,
              expired: 0,
              interrupted: 0,
            },
          });
        }, 45_000);

        it("keeps Mainnet's claimed turns and result identical when the Preprod pass throws or waits on a held lock", async () => {
          flag.on = true;
          await setPreprodControl("open", OPEN_GENERATION);

          for (const mode of ["throws", "locked"] as const) {
            const preOwner = await createBotFixture("preprod");
            const mainOwner = await createBotFixture("mainnet");

            const preprodIds = await createStaleRunningTurns({
              botId: preOwner.botId,
              workspaceId: preOwner.workspaceId,
              userId: preOwner.userId,
              network: "preprod",
              preprodGeneration: OPEN_GENERATION,
              count: 25,
              heartbeatBaseMs: Date.parse("2020-01-01T00:00:00Z"),
              idPrefix: mode === "throws" ? "01930001" : "01940001",
            });
            const mainnetIds = await createStaleRunningTurns({
              botId: mainOwner.botId,
              workspaceId: mainOwner.workspaceId,
              userId: mainOwner.userId,
              network: "mainnet",
              preprodGeneration: null,
              count: 25,
              heartbeatBaseMs: Date.parse("2020-01-02T00:00:00Z"),
              idPrefix: mode === "throws" ? "01930002" : "01940002",
            });

            const reconciledIds: string[] = [];
            const reconcileSpy = vi
              .spyOn(sokoBotControlPlane, "reconcileTurn")
              .mockImplementation(async (turnId) => {
                reconciledIds.push(turnId);
              });

            let querySpy: ReturnType<typeof vi.spyOn> | undefined;
            if (mode === "throws") {
              expectCoreLog("warn", "Could not sync Preprod Soko Bot turns", 1);
              const realQuery = Client.prototype.query;
              let injected = false;
              querySpy = vi
                .spyOn(Client.prototype, "query")
                .mockImplementation(function (
                  this: Client,
                  ...args: unknown[]
                ) {
                  if (
                    this === adminDb ||
                    this === observerDb ||
                    this === lockerDb
                  ) {
                    return realQuery.apply(this, args as never);
                  }
                  const [first, second] = args as [unknown, unknown];
                  const text =
                    typeof first === "string"
                      ? first
                      : ((first as { text?: string } | undefined)?.text ?? "");
                  const values =
                    typeof first === "object" &&
                    first !== null &&
                    "values" in first
                      ? (first as { values?: unknown[] }).values
                      : second;
                  const flatValues = Array.isArray(values) ? values.flat() : [];
                  if (
                    !injected &&
                    text.includes('"soko_bot_turn"') &&
                    flatValues.includes("preprod")
                  ) {
                    injected = true;
                    return Promise.reject(
                      new Error("Simulated Preprod turns query failure"),
                    ) as never;
                  }
                  return realQuery.apply(this, args as never);
                });
            } else {
              await lockerDb.query("BEGIN");
              await lockerDb.query(
                `SELECT id FROM ${sharedSchema}."soko_bot_turn" WHERE id = ANY($1::uuid[]) FOR UPDATE`,
                [preprodIds],
              );
            }

            let tickResult: Awaited<ReturnType<typeof runTurnsTick>>;
            let lockTimer: ReturnType<typeof setTimeout> | undefined;
            try {
              tickResult = await Promise.race([
                runTurnsTick(),
                new Promise<never>((_, reject) => {
                  lockTimer = setTimeout(
                    () =>
                      reject(
                        new Error(
                          "Turns sync waited past 3s on a held Preprod row lock",
                        ),
                      ),
                    3_000,
                  );
                }),
              ]);
            } finally {
              clearTimeout(lockTimer);
              querySpy?.mockRestore();
              reconcileSpy.mockRestore();
              if (mode === "locked") {
                await lockerDb.query("ROLLBACK").catch(() => undefined);
              }
            }

            expect(tickResult.response.status, mode).toBe(200);
            expect(reconciledIds, mode).toEqual(mainnetIds.slice(0, 20));
            expect(tickResult.event, mode).toMatchObject({
              sync: {
                lockKey: LOCK_KEY,
                outcome: "completed",
                lock: "released",
              },
              result: {
                claimed: 20,
                reconciled: 20,
                expired: 0,
                interrupted: 0,
              },
            });

            const untouchedPreprod = await prisma.sokoBotTurn.count({
              where: { id: { in: preprodIds }, leaseToken: "stale-initial" },
            });
            expect(untouchedPreprod, mode).toBe(25);
          }
        }, 60_000);

        it("expires stale-generation Preprod turns while paused, skips current-generation ones, and leaves Mainnet's full batch unchanged", async () => {
          flag.on = true;
          await setPreprodControl("paused", OPEN_GENERATION);

          const preOwner = await createBotFixture("preprod");
          const mainOwner = await createBotFixture("mainnet");

          const past = new Date(Date.now() - 120_000);
          const staleGenPreprodIds: string[] = [];
          for (let index = 0; index < 25; index += 1) {
            const id = `01950001-0000-7000-8000-${String(index + 1).padStart(12, "0")}`;
            staleGenPreprodIds.push(id);
            await prisma.sokoBotTurn.create({
              data: {
                id,
                network: "preprod",
                preprodGeneration: STALE_GENERATION,
                sokoBotId: preOwner.botId,
                workspaceId: preOwner.workspaceId,
                requestedByUserId: preOwner.userId,
                source: "CHAT",
                status: "RUNNING",
                clientTurnId: `stale-gen:${id}`,
                userMessage: `Stale generation ${index + 1}`,
                capabilityNames: [],
                eveSessionId: `session:${id}`,
                leaseToken: "stale-initial",
                leaseExpiresAt: past,
                reconcilerHeartbeatAt: past,
                deadlineAt: new Date(
                  Date.parse("2020-01-01T00:00:00Z") + index,
                ),
                costUsdMicros: 50_000n,
              },
            });
          }

          const currentGenPreprodIds = await createStaleRunningTurns({
            botId: preOwner.botId,
            workspaceId: preOwner.workspaceId,
            userId: preOwner.userId,
            network: "preprod",
            preprodGeneration: OPEN_GENERATION,
            count: 5,
            heartbeatBaseMs: Date.parse("2020-01-01T00:00:00Z"),
            idPrefix: "01950002",
          });

          const mainnetIds = await createStaleRunningTurns({
            botId: mainOwner.botId,
            workspaceId: mainOwner.workspaceId,
            userId: mainOwner.userId,
            network: "mainnet",
            preprodGeneration: null,
            count: 25,
            heartbeatBaseMs: Date.parse("2020-01-02T00:00:00Z"),
            idPrefix: "01950003",
          });

          const reconciledIds: string[] = [];
          vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
            async (turnId) => {
              reconciledIds.push(turnId);
            },
          );

          const tickResult = await runTurnsTick();
          expect(tickResult.response.status).toBe(200);
          expect(reconciledIds).toEqual(mainnetIds.slice(0, 20));

          const settledStaleGen = await prisma.sokoBotTurn.findMany({
            where: { id: { in: staleGenPreprodIds }, status: "FAILED" },
            select: { id: true, errorKind: true },
            orderBy: { id: "asc" },
          });
          expect(settledStaleGen.length).toBeGreaterThan(0);
          expect(settledStaleGen.length).toBeLessThanOrEqual(PREPROD_SHARE);
          for (const row of settledStaleGen) {
            expect(row.errorKind).toBe("soko_bot_network_stale");
          }

          const untouchedCurrentGen = await prisma.sokoBotTurn.count({
            where: {
              id: { in: currentGenPreprodIds },
              status: "RUNNING",
              leaseToken: "stale-initial",
            },
          });
          expect(untouchedCurrentGen).toBe(currentGenPreprodIds.length);

          expect(
            await createNetworkScope("mainnet").networkDb.transaction.count({
              where: { userId: preOwner.userId, amount: { lt: 0n } },
            }),
          ).toBe(0);
        }, 45_000);
      },
    );
  },
);
