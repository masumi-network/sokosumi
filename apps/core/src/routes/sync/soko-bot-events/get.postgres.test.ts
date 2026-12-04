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
  raisePreprodGeneration,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { reserveEventOccurrence } from "@/lib/soko-bot/event-inbox";
import type { StartSokoBotTurnInput } from "@/lib/soko-bot/turn-start";
import mountGetSokoBotEventsSync from "@/routes/sync/soko-bot-events/get";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { SOKO_EVENTS_SYNC_KEY } from "@/services/soko-bot-events-sync.service";
import * as proactive from "@/services/soko-bot-proactive.service";
import { coreLogEvents } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout, testSchemaNames } from "@/test/split-layout";
import vercelConfig from "../../../../vercel.json" with { type: "json" };

const MAINNET_LOCK_KEY = "soko-bot-events-sync";
const PREPROD_LOCK_KEY = "preprod:soko-bot-events-sync";
const PREPROD_JOB_CURSOR_KEY = `preprod:${SOKO_EVENTS_SYNC_KEY}`;
const PREPROD_TASK_CURSOR_KEY = `preprod:${SOKO_EVENTS_SYNC_KEY}:task`;
const OPEN_GENERATION = 7;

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
  "GET /sync/soko-bot-events and GET /sync/preprod/soko-bot-events",
  () => {
    let adminDb: Client;
    let cleanups: Array<() => Promise<unknown>> = [];

    const schemas = testSchemaNames();
    const sharedSchema = `"${schemas.DATABASE_SCHEMA_SHARED}"`;
    const mainnetSchema = `"${schemas.DATABASE_SCHEMA_MAINNET}"`;
    const preprodSchema = `"${schemas.DATABASE_SCHEMA_PREPROD}"`;

    const allSyncKeys = [
      PREPROD_PAUSE_KEY,
      PREPROD_GENERATION_KEY,
      SOKO_EVENTS_SYNC_KEY,
      PREPROD_JOB_CURSOR_KEY,
      PREPROD_TASK_CURSOR_KEY,
    ];

    beforeAll(async () => {
      adminDb = new Client({ connectionString: process.env.DATABASE_URL });
      await adminDb.connect();
    }, 30_000);

    beforeEach(async () => {
      cleanups = [];
      flag.on = false;
      vi.spyOn(proactive, "proactiveGate").mockResolvedValue({
        ok: true,
        usedToday: 0,
        limit: 1_000,
      });
      await prisma.lock.deleteMany({
        where: { key: { in: [MAINNET_LOCK_KEY, PREPROD_LOCK_KEY] } },
      });
      await prisma.syncMetadata.deleteMany({
        where: { key: { in: allSyncKeys } },
      });
      const past = new Date("2020-01-01T00:00:00Z");
      await prisma.syncMetadata.create({
        data: {
          key: SOKO_EVENTS_SYNC_KEY,
          createdAt: past,
          lastSyncedAt: past,
        },
      });
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      for (const cleanup of cleanups.reverse()) {
        await cleanup();
      }
      await prisma.lock.deleteMany({
        where: { key: { in: [MAINNET_LOCK_KEY, PREPROD_LOCK_KEY] } },
      });
      await prisma.syncMetadata.deleteMany({
        where: { key: { in: allSyncKeys } },
      });
    }, 60_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      try {
        await prisma.lock.deleteMany({
          where: { key: { in: [MAINNET_LOCK_KEY, PREPROD_LOCK_KEY] } },
        });
        await prisma.syncMetadata.deleteMany({
          where: { key: { in: allSyncKeys } },
        });
      } finally {
        await adminDb?.end();
        await prisma.$disconnect();
      }
    }, 30_000);

    function createSyncApp() {
      const app = new Hono();
      const syncRouter = new Hono();
      mountGetSokoBotEventsSync(syncRouter);
      app.route("/sync", syncRouter);
      return app;
    }

    async function drainAll(list: Promise<unknown>[]) {
      let cursor = 0;
      while (cursor < list.length) {
        const batch = list.slice(cursor);
        cursor = list.length;
        await Promise.all(batch);
      }
    }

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

    async function seedWorld(network: "mainnet" | "preprod") {
      const userId = randomUUID();
      const workspaceId = uuidv7();
      await prisma.user.create({
        data: {
          id: userId,
          name: "Events sync fixture owner",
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
          proactivePaused: false,
          proactiveDailyLimit: 1_000,
        },
      });
      const originTurn = await prisma.sokoBotTurn.create({
        data: {
          network,
          preprodGeneration: network === "preprod" ? OPEN_GENERATION : null,
          sokoBotId: bot.id,
          workspaceId,
          requestedByUserId: userId,
          source: "CHAT",
          status: "COMPLETED",
          clientTurnId: `origin:${randomUUID()}`,
          userMessage: "Origin turn",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 3_600_000),
        },
      });
      const netDb = createNetworkScope(network).networkDb;
      const agent = await netDb.agent.create({
        data: {
          blockchainIdentifier: randomUUID(),
          name: `${network} Agent`,
          isShown: true,
          lastUptimeCheck: new Date(),
          uptimeCount: 1,
          uptimeCheckCount: 1,
          pricing: { create: { pricingType: "FREE" } },
        },
      });

      cleanups.push(async () => {
        const ownDb = createNetworkScope(network).networkDb;
        await ownDb.job.deleteMany({ where: { agentId: agent.id } });
        await ownDb.agent.deleteMany({ where: { id: agent.id } });
        await ownDb.agentPricing.deleteMany({ where: { id: agent.pricingId } });
        await createNetworkScope(
          "mainnet",
        ).networkDb.sokoBotSchedule.deleteMany({
          where: { sokoBotId: bot.id },
        });
        await prisma.sokoBotEventInbox.deleteMany({ where: { botId: bot.id } });
        await prisma.sokoBotDelegation.deleteMany({
          where: { turn: { sokoBotId: bot.id } },
        });
        await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: bot.id } });
        await prisma.sokoBot.deleteMany({ where: { id: bot.id } });
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      });

      return {
        userId,
        workspaceId,
        botId: bot.id,
        originTurnId: originTurn.id,
        agentId: agent.id,
      };
    }

    function stubStartTurnWithRealAdmission(
      beforeAdmission?: (input: StartSokoBotTurnInput) => Promise<void>,
    ) {
      const starts: StartSokoBotTurnInput[] = [];
      const spy = vi
        .spyOn(sokoBotControlPlane, "startTurn")
        .mockImplementation(async (input) => {
          starts.push(structuredClone(input));
          await beforeAdmission?.(input);
          const { requirePreprodTurnMayProceed } = await import(
            "@/helpers/preprod-control"
          );
          return prisma.$transaction(async (tx) => {
            const admittedGeneration =
              input.network === "preprod"
                ? await requirePreprodTurnMayProceed(
                    {
                      sokoBotId: input.sokoBotId ?? "",
                      workspaceId: input.workspaceId,
                      askerId: input.userId,
                      chatMentionId: null,
                      expectedPreprodGeneration:
                        input.expectedPreprodGeneration,
                    },
                    { db: tx },
                  )
                : null;
            const turn = await tx.sokoBotTurn.create({
              data: {
                network: input.network,
                preprodGeneration: admittedGeneration,
                sokoBotId: input.sokoBotId ?? "",
                workspaceId: input.workspaceId,
                requestedByUserId: input.userId,
                source: "EVENT",
                status: "RUNNING",
                clientTurnId: input.clientTurnId,
                userMessage: input.message,
                capabilityNames: [],
                eveSessionId: `session:${randomUUID()}`,
                leaseToken: "event-lease",
                leaseExpiresAt: new Date(Date.now() + 600_000),
                deadlineAt: new Date(Date.now() + 600_000),
              },
            });
            for (const occurrence of input.eventBatch ?? []) {
              await reserveEventOccurrence(
                tx,
                turn.sokoBotId,
                turn.id,
                input.network,
                occurrence,
              );
              await tx.sokoBotDelegation.updateMany({
                where: { id: { in: occurrence.delegationIds ?? [] } },
                data: {
                  lastSeenStatus: occurrence.status,
                  lastSeenEventId: occurrence.eventId,
                  ...(occurrence.delegationEventAt !== undefined
                    ? { lastSeenEventAt: occurrence.delegationEventAt }
                    : {}),
                },
              });
            }
            return {
              turnId: turn.id,
              sokoBotId: turn.sokoBotId,
              status: "RUNNING",
              route: "EVENT",
              capabilities: [],
              duplicate: false,
              sessionId: turn.eveSessionId ?? turn.id,
              reconciliationLeaseToken: "event-lease",
            };
          });
        });
      return { starts, spy };
    }

    it("schedules /sync/preprod/soko-bot-events every minute in apps/core/vercel.json", () => {
      expect(vercelConfig.crons).toContainEqual({
        path: "/sync/preprod/soko-bot-events",
        schedule: "* * * * *",
      });
    });

    it("skips the Preprod events tick while Preprod is off without a database write or Network table read, and runs the Mainnet events tick on Mainnet only", async () => {
      flag.on = false;
      const app = createSyncApp();

      const preprodBg: Promise<unknown>[] = [];
      const preprodRecorder = recordStatements();
      let preprodRes: Response;
      try {
        preprodRes = await waitUntilStore.run(preprodBg, async () => {
          const res = await app.request(
            "http://localhost/sync/preprod/soko-bot-events",
            { headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` } },
          );
          await drainAll(preprodBg);
          return res;
        });
      } finally {
        preprodRecorder.restore();
      }

      expect(preprodRes.status).toBe(200);
      expect(await preprodRes.json()).toEqual({
        message: "Sync skipped",
        reason: "off",
      });
      // Zero database reads or writes while Preprod is switched off.
      expect(preprodRecorder.texts).toEqual([]);
      expect(
        await prisma.lock.count({ where: { key: PREPROD_LOCK_KEY } }),
      ).toBe(0);

      const mainBg: Promise<unknown>[] = [];
      const mainRecorder = recordStatements();
      let mainRes: Response;
      try {
        mainRes = await waitUntilStore.run(mainBg, async () => {
          const res = await app.request(
            "http://localhost/sync/soko-bot-events",
            { headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` } },
          );
          await drainAll(mainBg);
          return res;
        });
      } finally {
        mainRecorder.restore();
      }

      expect(mainRes.status).toBe(200);
      await inspectStatements(mainRecorder, "mainnet");
      const mainEvent = coreLogEvents().find(
        (entry) =>
          entry.operation === "cron_sync" &&
          (entry.sync as { lockKey?: string } | undefined)?.lockKey ===
            MAINNET_LOCK_KEY,
      );
      expect(mainEvent).toMatchObject({
        sync: {
          lockKey: MAINNET_LOCK_KEY,
          outcome: "completed",
          lock: "released",
        },
        result: {
          adopted: expect.any(Number),
          watches: expect.any(Object),
          delegatedWork: expect.any(Object),
          taskInterest: expect.any(Object),
          taskboard: expect.any(Object),
          standups: expect.any(Object),
          weeksInReview: expect.any(Object),
        },
      });
    }, 30_000);

    describe.runIf(onSplitLayout)(
      "with Preprod enabled on the split layout",
      () => {
        it("runs all Mainnet events steps in its own tick while 500 Preprod delegations hold reconciliation under the Preprod tick's own lock", async () => {
          flag.on = true;
          await setPreprodControl("open", OPEN_GENERATION);

          const preWorld = await seedWorld("preprod");
          const mainWorld = await seedWorld("mainnet");

          const eventTime = new Date("2026-06-01T00:00:00Z");
          const preJobIds: string[] = [];
          const preEventIds: string[] = [];
          const preDelIds: string[] = [];
          for (let index = 0; index < 500; index += 1) {
            const pad = String(index + 1).padStart(12, "0");
            preJobIds.push(`01960001-0000-7000-8000-${pad}`);
            preEventIds.push(`01960002-0000-7000-8000-${pad}`);
            preDelIds.push(`01960003-0000-7000-8000-${pad}`);
          }
          await adminDb.query(
            `INSERT INTO ${preprodSchema}."Job" (id, "updatedAt", "workspaceId", "ownerId", "agentId", "agentJobId", "jobType", name)
             SELECT j, now(), $2::uuid, $3, $4::uuid, 'agent-job-' || j::text, 'FREE', 'Preprod Job ' || j::text
             FROM unnest($1::uuid[]) AS j`,
            [
              preJobIds,
              preWorld.workspaceId,
              preWorld.userId,
              preWorld.agentId,
            ],
          );
          await adminDb.query(
            `INSERT INTO ${preprodSchema}."jobEvent" (id, "createdAt", "updatedAt", "jobId", status)
             SELECT e, $3::timestamptz, $3::timestamptz, j, 'AWAITING_INPUT'
             FROM unnest($1::uuid[], $2::uuid[]) AS pair(e, j)`,
            [preEventIds, preJobIds, eventTime],
          );
          await adminDb.query(
            `INSERT INTO ${sharedSchema}."soko_bot_delegation"
               (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "lastSeenStatus", outcome)
             SELECT d, now(), $2::uuid, 'call:' || d::text, 'JOB', 'hire_agent', 'preprod', $3::int, 'RUNNING', 'accepted'
             FROM unnest($1::uuid[]) AS d`,
            [preDelIds, preWorld.originTurnId, OPEN_GENERATION],
          );
          await adminDb.query(
            `INSERT INTO ${preprodSchema}."soko_bot_delegation_job" ("delegationId", network, "jobId")
             SELECT d, 'preprod', j
             FROM unnest($1::uuid[], $2::uuid[]) AS pair(d, j)`,
            [preDelIds, preJobIds],
          );

          const mainJobId = uuidv7();
          const mainEventId = uuidv7();
          const mainDelId = uuidv7();
          await createNetworkScope("mainnet").networkDb.job.create({
            data: {
              id: mainJobId,
              name: "Mainnet Delegated Job",
              workspaceId: mainWorld.workspaceId,
              ownerId: mainWorld.userId,
              agentId: mainWorld.agentId,
              agentJobId: `main-${mainJobId}`,
              jobType: "FREE",
              events: {
                create: {
                  id: mainEventId,
                  status: "COMPLETED",
                  createdAt: eventTime,
                },
              },
            },
          });
          await adminDb.query(
            `INSERT INTO ${sharedSchema}."soko_bot_delegation"
               (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "lastSeenStatus", outcome)
             VALUES ($1, now(), $2, $3, 'JOB', 'hire_agent', 'mainnet', 'RUNNING', 'accepted')`,
            [mainDelId, mainWorld.originTurnId, `call:${mainDelId}`],
          );
          await adminDb.query(
            `INSERT INTO ${mainnetSchema}."soko_bot_delegation_job" ("delegationId", network, "jobId")
             VALUES ($1, 'mainnet', $2)`,
            [mainDelId, mainJobId],
          );

          stubStartTurnWithRealAdmission();
          const enteredPreprodReconcile = Promise.withResolvers<void>();
          const releasePreprodReconcile = Promise.withResolvers<void>();
          vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockImplementation(
            async (turnId) => {
              const turn = await prisma.sokoBotTurn.findUnique({
                where: { id: turnId },
                select: { network: true },
              });
              if (turn?.network === "preprod") {
                enteredPreprodReconcile.resolve();
                await releasePreprodReconcile.promise;
              }
            },
          );

          const app = createSyncApp();
          const preprodBg: Promise<unknown>[] = [];
          try {
            const preprodRes = await waitUntilStore.run(preprodBg, () =>
              app.request("http://localhost/sync/preprod/soko-bot-events", {
                headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` },
              }),
            );
            expect(preprodRes.status).toBe(200);
            await enteredPreprodReconcile.promise;

            // Preprod holds its own lock while inline reconciliation is blocked.
            const overlappingPreprodBg: Promise<unknown>[] = [];
            const overlappingRes = await waitUntilStore.run(
              overlappingPreprodBg,
              async () => {
                const res = await app.request(
                  "http://localhost/sync/preprod/soko-bot-events",
                  {
                    headers: {
                      Authorization: `Bearer ${getEnv().CRON_SECRET}`,
                    },
                  },
                );
                await drainAll(overlappingPreprodBg);
                return res;
              },
            );
            expect(overlappingRes.status).toBe(409);

            // Mainnet events tick runs all seven steps in its own run without waiting on Preprod.
            const mainBg: Promise<unknown>[] = [];
            const mainRecorder = recordStatements();
            let mainRes: Response;
            let mainTimer: ReturnType<typeof setTimeout> | undefined;
            try {
              mainRes = await Promise.race([
                waitUntilStore.run(mainBg, async () => {
                  const res = await app.request(
                    "http://localhost/sync/soko-bot-events",
                    {
                      headers: {
                        Authorization: `Bearer ${getEnv().CRON_SECRET}`,
                      },
                    },
                  );
                  await drainAll(mainBg);
                  return res;
                }),
                new Promise<never>((_, reject) => {
                  mainTimer = setTimeout(
                    () =>
                      reject(
                        new Error(
                          "Mainnet events tick blocked on held Preprod reconciliation",
                        ),
                      ),
                    5_000,
                  );
                }),
              ]);
            } finally {
              clearTimeout(mainTimer);
              mainRecorder.restore();
            }

            expect(mainRes.status).toBe(200);
            await inspectStatements(mainRecorder, "mainnet");
            const mainEvent = coreLogEvents().find(
              (entry) =>
                entry.operation === "cron_sync" &&
                (entry.sync as { lockKey?: string } | undefined)?.lockKey ===
                  MAINNET_LOCK_KEY,
            );
            expect(mainEvent).toMatchObject({
              sync: {
                lockKey: MAINNET_LOCK_KEY,
                outcome: "completed",
                lock: "released",
              },
              result: {
                adopted: expect.any(Number),
                watches: expect.any(Object),
                delegatedWork: { woken: 1 },
                taskInterest: expect.any(Object),
                taskboard: expect.any(Object),
                standups: expect.any(Object),
                weeksInReview: expect.any(Object),
              },
            });
            expect(
              await prisma.lock.findUnique({
                where: { key: PREPROD_LOCK_KEY },
              }),
            ).toMatchObject({ isLocked: true });
          } finally {
            releasePreprodReconcile.resolve();
            await drainAll(preprodBg);
          }

          const preprodEvent = coreLogEvents().find(
            (entry) =>
              entry.operation === "cron_sync" &&
              (entry.sync as { lockKey?: string } | undefined)?.lockKey ===
                PREPROD_LOCK_KEY &&
              (entry.sync as { outcome?: string } | undefined)?.outcome ===
                "completed",
          );
          expect(preprodEvent).toMatchObject({
            sync: {
              lockKey: PREPROD_LOCK_KEY,
              outcome: "completed",
              lock: "released",
            },
            result: {
              delegatedWork: { scanned: 500, woken: 1 },
            },
          });
        }, 60_000);

        it("answers skipped when paused, defers without consuming cursors when paused after read, and wakes once after reopening", async () => {
          flag.on = true;
          await setPreprodControl("paused", OPEN_GENERATION);

          const preWorld = await seedWorld("preprod");
          const jobId = uuidv7();
          const eventId = uuidv7();
          const delId = uuidv7();
          const eventTime = new Date("2026-06-01T00:00:00Z");

          await createNetworkScope("preprod").networkDb.job.create({
            data: {
              id: jobId,
              name: "Paused Preprod Job",
              workspaceId: preWorld.workspaceId,
              ownerId: preWorld.userId,
              agentId: preWorld.agentId,
              agentJobId: `pre-${jobId}`,
              jobType: "FREE",
              events: {
                create: {
                  id: eventId,
                  status: "AWAITING_INPUT",
                  createdAt: eventTime,
                },
              },
            },
          });
          await adminDb.query(
            `INSERT INTO ${sharedSchema}."soko_bot_delegation"
               (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "lastSeenStatus", outcome)
             VALUES ($1, now(), $2, $3, 'JOB', 'hire_agent', 'preprod', $4, 'RUNNING', 'accepted')`,
            [delId, preWorld.originTurnId, `call:${delId}`, OPEN_GENERATION],
          );
          await adminDb.query(
            `INSERT INTO ${preprodSchema}."soko_bot_delegation_job" ("delegationId", network, "jobId")
             VALUES ($1, 'preprod', $2)`,
            [delId, jobId],
          );

          vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockResolvedValue(
            undefined as never,
          );

          const app = createSyncApp();

          // 1. Already paused before request: skipped without lock or write.
          const pausedBg: Promise<unknown>[] = [];
          const pausedRes = await waitUntilStore.run(pausedBg, async () => {
            const res = await app.request(
              "http://localhost/sync/preprod/soko-bot-events",
              { headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` } },
            );
            await drainAll(pausedBg);
            return res;
          });
          expect(pausedRes.status).toBe(200);
          expect(await pausedRes.json()).toEqual({
            message: "Sync skipped",
            reason: "paused",
          });
          expect(
            await prisma.lock.count({ where: { key: PREPROD_LOCK_KEY } }),
          ).toBe(0);
          expect(
            await prisma.sokoBotTurn.count({
              where: { sokoBotId: preWorld.botId, source: "EVENT" },
            }),
          ).toBe(0);

          // 2. Open at tick start, then paused after page read and before startTurn's transaction:
          // no turn starts, delegation cursor and sync cursor stay unchanged.
          await setPreprodControl("open", OPEN_GENERATION);
          let pauseBeforeStart = true;
          stubStartTurnWithRealAdmission(async () => {
            if (pauseBeforeStart) {
              pauseBeforeStart = false;
              await setPreprodControl("paused", OPEN_GENERATION);
            }
          });

          const midPauseBg: Promise<unknown>[] = [];
          const midPauseRes = await waitUntilStore.run(midPauseBg, async () => {
            const res = await app.request(
              "http://localhost/sync/preprod/soko-bot-events",
              { headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` } },
            );
            await drainAll(midPauseBg);
            return res;
          });
          expect(midPauseRes.status).toBe(200);
          expect(
            await prisma.sokoBotTurn.count({
              where: { sokoBotId: preWorld.botId, source: "EVENT" },
            }),
          ).toBe(0);
          expect(
            await prisma.sokoBotDelegation.findUniqueOrThrow({
              where: { id: delId },
              select: { lastSeenStatus: true, lastSeenEventId: true },
            }),
          ).toEqual({ lastSeenStatus: "RUNNING", lastSeenEventId: null });
          expect(
            await prisma.syncMetadata.findUnique({
              where: { key: PREPROD_JOB_CURSOR_KEY },
            }),
          ).toBeNull();

          // 3. Reopen Preprod: wakes once at the delegation's generation.
          await setPreprodControl("open", OPEN_GENERATION);
          const reopenBg: Promise<unknown>[] = [];
          const reopenRes = await waitUntilStore.run(reopenBg, async () => {
            const res = await app.request(
              "http://localhost/sync/preprod/soko-bot-events",
              { headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` } },
            );
            await drainAll(reopenBg);
            return res;
          });
          expect(reopenRes.status).toBe(200);
          const eventTurns = await prisma.sokoBotTurn.findMany({
            where: { sokoBotId: preWorld.botId, source: "EVENT" },
            select: { network: true, preprodGeneration: true },
          });
          expect(eventTurns).toEqual([
            { network: "preprod", preprodGeneration: OPEN_GENERATION },
          ]);
          expect(
            await prisma.sokoBotDelegation.findUniqueOrThrow({
              where: { id: delId },
              select: { lastSeenStatus: true, lastSeenEventId: true },
            }),
          ).toEqual({
            lastSeenStatus: "AWAITING_INPUT",
            lastSeenEventId: eventId,
          });
        }, 45_000);

        it("does nothing and leaves cursors untouched when the generation changes between the Preprod tick's read and start", async () => {
          flag.on = true;
          await setPreprodControl("open", OPEN_GENERATION);

          const preWorld = await seedWorld("preprod");
          const jobId = uuidv7();
          const eventId = uuidv7();
          const delId = uuidv7();
          const eventTime = new Date("2026-06-01T00:00:00Z");

          await createNetworkScope("preprod").networkDb.job.create({
            data: {
              id: jobId,
              name: "Generation Fence Preprod Job",
              workspaceId: preWorld.workspaceId,
              ownerId: preWorld.userId,
              agentId: preWorld.agentId,
              agentJobId: `gen-${jobId}`,
              jobType: "FREE",
              events: {
                create: {
                  id: eventId,
                  status: "COMPLETED",
                  createdAt: eventTime,
                },
              },
            },
          });
          await adminDb.query(
            `INSERT INTO ${sharedSchema}."soko_bot_delegation"
               (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "lastSeenStatus", outcome)
             VALUES ($1, now(), $2, $3, 'JOB', 'hire_agent', 'preprod', $4, 'RUNNING', 'accepted')`,
            [delId, preWorld.originTurnId, `call:${delId}`, OPEN_GENERATION],
          );
          await adminDb.query(
            `INSERT INTO ${preprodSchema}."soko_bot_delegation_job" ("delegationId", network, "jobId")
             VALUES ($1, 'preprod', $2)`,
            [delId, jobId],
          );

          vi.spyOn(sokoBotControlPlane, "reconcileTurn").mockResolvedValue(
            undefined as never,
          );

          let raised = false;
          stubStartTurnWithRealAdmission(async () => {
            if (!raised) {
              raised = true;
              await raisePreprodGeneration();
            }
          });

          const app = createSyncApp();
          const bg: Promise<unknown>[] = [];
          const res = await waitUntilStore.run(bg, async () => {
            const response = await app.request(
              "http://localhost/sync/preprod/soko-bot-events",
              { headers: { Authorization: `Bearer ${getEnv().CRON_SECRET}` } },
            );
            await drainAll(bg);
            return response;
          });

          expect(res.status).toBe(200);
          expect(raised).toBe(true);
          expect(
            await prisma.sokoBotTurn.count({
              where: { sokoBotId: preWorld.botId, source: "EVENT" },
            }),
          ).toBe(0);
          expect(
            await prisma.sokoBotDelegation.findUniqueOrThrow({
              where: { id: delId },
              select: { lastSeenStatus: true, lastSeenEventId: true },
            }),
          ).toEqual({ lastSeenStatus: "RUNNING", lastSeenEventId: null });
          expect(
            await prisma.syncMetadata.findUnique({
              where: { key: PREPROD_JOB_CURSOR_KEY },
            }),
          ).toBeNull();
        }, 45_000);
      },
    );
  },
);
