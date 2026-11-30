/**
 * PostgreSQL proof for owner-schedule taint serialization, legacy null-prompt
 * schedule reservation binding, and maxRuns stopRule preservation across
 * non-owner prompt downgrades. Runs on both the ordinary and split schemas.
 *
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/lib/soko-bot/owner-schedule-taint.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import type { SokoBotRuntime } from "@sokosumi/soko-bot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jsonInput } from "@/helpers/prisma-json";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import type {
  BuiltContextPacket,
  ContextPacketBuilder,
} from "@/lib/soko-bot/context-packet";
import {
  attenuateForChildWork,
  mintTurnOwnerAuthority,
} from "@/lib/soko-bot/owner-authority";
import {
  isOwnerAuthoredCustomSchedule,
  storedOwnerSchedulePolicy,
  storedTurnBudgetClass,
} from "@/lib/soko-bot/owner-schedule-taint";
import {
  isTainted,
  lockTurnRuntimeEvents,
  RuntimeEventLog,
  runtimeEvent,
  SokoBotTaintedActionError,
  WEB_TAINT_EVENT,
} from "@/lib/soko-bot/turn-loop";
import { SokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { resolveBotScheduleAuthority } from "@/services/soko-bot-runtime/schedule-scope";
import type { AuthorizedSokoBotRuntime } from "@/services/soko-bot-runtime.service";
import { recordCompletedScheduleRun } from "@/services/soko-bot-schedule.service";
import { registerWatch } from "@/services/soko-bot-watches.service";

vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

async function waitForAdvisoryWaiter(): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND NOT granted
          AND database = (
            SELECT oid FROM pg_database WHERE datname = current_database()
          )
      ) AS waiting
    `;
    if (rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for concurrent advisory lock waiter");
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function stubContextPacket(): BuiltContextPacket {
  return {
    packet: {
      schemaVersion: 1,
      generatedAt: "2026-11-29T18:00:00.000Z",
      hash: "pg-test-context-hash",
      trigger: {
        source: "SCHEDULE",
        route: "DELEGATE_TASK",
        confidence: 1,
        requestedOutcome: "Schedule run",
        askedBy: { kind: "OWNER", name: "Owner", trust: "untrusted-data" },
      },
      actor: {},
      workspace: {},
      projects: [],
      tasks: [],
      coworkers: [],
      agents: [],
      jobs: [],
      pendingDecisions: [],
      recentTurns: [],
      memory: {
        version: 0,
        hash: "memory-hash-0",
        markdown: "",
      },
      counts: {},
      omissions: {},
    },
    byteSize: 100,
    tokenEstimate: 25,
    counts: {},
    omissions: {},
  };
}

describe.skipIf(!enabled)(
  "owner-schedule taint serialization, legacy reservation, and stopRule preservation on PostgreSQL",
  () => {
    let ownerId: string;
    let teammateId: string;
    let orgId: string;
    let workspaceId: string;
    let botId: string;
    let roomId: string;

    beforeEach(async () => {
      ownerId = randomUUID();
      teammateId = randomUUID();
      orgId = randomUUID();
      await prisma.user.createMany({
        data: [
          {
            id: ownerId,
            name: "Schedule Owner",
            email: `${ownerId}@example.test`,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            id: teammateId,
            name: "Teammate",
            email: `${teammateId}@example.test`,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      });
      await prisma.organization.create({
        data: {
          id: orgId,
          name: "Schedule Test Org",
          slug: `sched-test-${orgId.slice(0, 8)}`,
          createdAt: new Date(),
        },
      });
      workspaceId = (
        await prisma.workspace.create({
          data: { userId: ownerId },
        })
      ).id;
      const mainnet = createNetworkScope("mainnet").networkDb;
      const grant = await mainnet.transaction.create({
        data: { userId: ownerId, amount: 100_000n * 10_000_000_000n },
      });
      await mainnet.creditBucket.create({
        data: {
          userId: ownerId,
          amount: grant.amount,
          sourceTransactionId: grant.id,
        },
      });
      botId = (
        await prisma.sokoBot.create({
          data: {
            userId: ownerId,
            workspaceId,
            versionId: "v36",
            status: "RUNNING",
            proactiveDailyLimit: 10_000,
          },
        })
      ).id;
      roomId = (
        await prisma.chatRoom.create({
          data: {
            kind: "channel",
            name: "Everyone",
            slug: "everyone",
            discoverability: "public",
            organizationId: orgId,
            createdByUserId: ownerId,
          },
        })
      ).id;
      await prisma.chatRoomSokoBotMember.create({
        data: { roomId, sokoBotId: botId },
      });
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      const mainnet = createNetworkScope("mainnet").networkDb;
      if (botId) {
        await prisma.sokoBotWatch.deleteMany({ where: { sokoBotId: botId } });
        await prisma.sokoBotSchedule.deleteMany({
          where: { sokoBotId: botId },
        });
        await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
      }
      if (ownerId) {
        await prisma.chatRoom.deleteMany({
          where: { createdByUserId: ownerId },
        });
      }
      if (botId) {
        await prisma.sokoBot.deleteMany({ where: { id: botId } });
      }
      if (ownerId) {
        await mainnet.sokoBotUsage.deleteMany({ where: { userId: ownerId } });
        await mainnet.creditBucket.deleteMany({ where: { userId: ownerId } });
        await mainnet.transaction.deleteMany({ where: { userId: ownerId } });
      }
      if (workspaceId) {
        await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      }
      if (orgId) {
        await prisma.organization.deleteMany({ where: { id: orgId } });
      }
      if (ownerId && teammateId) {
        await prisma.user.deleteMany({
          where: { id: { in: [ownerId, teammateId] } },
        });
      }
    });

    async function seedScheduleTurn(clientTurnId: string) {
      return prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          requestedByUserId: ownerId,
          workspaceId,
          versionId: "v36",
          source: "SCHEDULE",
          status: "RUNNING",
          clientTurnId,
          userMessage: "Post the daily roundup to #Everyone.",
          capabilityNames: ["web_fetch", "post_chat", "wait_for"],
          deadlineAt: new Date(Date.now() + 30 * 60_000),
        },
      });
    }

    function watchAuth(
      turnId: string,
      clientTurnId: string,
    ): AuthorizedSokoBotRuntime {
      const nowSeconds = Math.floor(Date.now() / 1_000);
      return {
        scope: createNetworkScope("mainnet"),
        provenance: { network: "mainnet" },
        askedByKind: "OWNER",
        classificationConfidence: 1,
        toolCallLimit: 40,
        reader: {
          userId: ownerId,
          audience: "OWNER",
          sharedScope: null,
        },
        grant: {
          issuer: "sokosumi-core",
          audience: "soko-bot-runtime",
          subject: ownerId,
          jwtId: randomUUID(),
          sokoBotId: botId,
          userId: ownerId,
          workspaceId,
          sessionId: "sess-pg-1",
          turnId,
          contextSnapshotId: randomUUID(),
          memoryRevisionId: null,
          memoryVersion: 1,
          capabilities: ["wait_for", "send_message"],
          issuedAt: nowSeconds,
          expiresAt: nowSeconds + 3_600,
        },
        turn: {
          id: turnId,
          clientTurnId,
          sokoBotId: botId,
          workspaceId,
          actingUserId: ownerId,
          requestedByUserId: ownerId,
          askedByUserId: null,
          parentTurnId: null,
          botProjectId: null,
          eveSessionId: "sess-pg-1",
          versionId: "v36",
          modelId: null,
          source: "SCHEDULE",
          chainDepth: 0,
          intentId: null,
          intentRevision: 0,
        },
      };
    }

    it("forces real Postgres 40001 retry and blocks watch creation when WEB_TAINT_EVENT commits ahead of a stale SERIALIZABLE snapshot (Ordering A)", async () => {
      const clientTurnId = `schedule:${randomUUID()}:2026-11-29T18:00:00.000Z`;
      const turn = await seedScheduleTurn(clientTurnId);
      const log = new RuntimeEventLog(turn.id, "sess-pg-1");

      // Part 1: Direct proof that `lockTurnRuntimeEvents` + `RuntimeEventLog.write`
      // forces a real Postgres 40001 serialization retry (`attempts >= 2`) so a
      // SERIALIZABLE reader whose snapshot predates `WEB_TAINT_EVENT` retries
      // with a fresh snapshot and observes `isTainted === true`.
      const taintLockHeld = deferred();
      const releaseTaint = deferred();
      const taintPromise = log.appendUnless(
        runtimeEvent(WEB_TAINT_EVENT, {
          source: "web_fetch",
          url: "https://example.test",
        }),
        [],
        async () => {
          taintLockHeld.resolve();
          await releaseTaint.promise;
          return true;
        },
      );
      await taintLockHeld.promise;

      let attempts = 0;
      const readerPromise = serializableTransaction(async (tx) => {
        attempts += 1;
        await lockTurnRuntimeEvents(tx, turn.id);
        return isTainted(turn.id, tx);
      }, "Turn taint check raced concurrently");
      await waitForAdvisoryWaiter();
      releaseTaint.resolve();

      expect(await taintPromise).toBe(true);
      expect(await readerPromise).toBe(true);
      expect(attempts).toBeGreaterThanOrEqual(2);

      // Part 2: End-to-end production `registerWatch` race on a fresh turn —
      // `registerWatch` freezes its SERIALIZABLE snapshot before taint commits,
      // hits 40001 on `soko_bot_turn FOR UPDATE`, retries with fresh snapshot,
      // sees `WEB_TAINT_EVENT`, throws `SokoBotTaintedActionError`, and writes 0 watches.
      const turn2 = await seedScheduleTurn(
        `schedule:${randomUUID()}:2026-11-29T18:05:00.000Z`,
      );
      const log2 = new RuntimeEventLog(turn2.id, "sess-pg-2");
      const taint2Held = deferred();
      const releaseTaint2 = deferred();
      const taint2Promise = log2.appendUnless(
        runtimeEvent(WEB_TAINT_EVENT, {
          source: "web_fetch",
          url: "https://example.test/2",
        }),
        [],
        async () => {
          taint2Held.resolve();
          await releaseTaint2.promise;
          return true;
        },
      );
      await taint2Held.promise;

      const watchPromise = registerWatch(
        watchAuth(turn2.id, turn2.clientTurnId),
        {
          kind: "chat_reply",
          id: roomId,
          then: "spawn untainted follow-up",
        },
      );
      await waitForAdvisoryWaiter();
      releaseTaint2.resolve();

      expect(await taint2Promise).toBe(true);
      await expect(watchPromise).rejects.toBeInstanceOf(
        SokoBotTaintedActionError,
      );
      expect(
        await prisma.sokoBotWatch.count({ where: { turnId: turn2.id } }),
      ).toBe(0);
    });

    it("serializes taint behind an untainted SERIALIZABLE watch transaction without deadlock (Ordering B)", async () => {
      const clientTurnId = `schedule:${randomUUID()}:2026-11-29T18:10:00.000Z`;
      const turn = await seedScheduleTurn(clientTurnId);
      const log = new RuntimeEventLog(turn.id, "sess-pg-b");

      const writerLocked = deferred();
      const releaseWriter = deferred();
      const order: string[] = [];

      const writerPromise = serializableTransaction(async (tx) => {
        await lockTurnRuntimeEvents(tx, turn.id);
        expect(await isTainted(turn.id, tx)).toBe(false);
        writerLocked.resolve();
        await releaseWriter.promise;
        const created = await tx.sokoBotWatch.create({
          data: {
            kind: "chat_reply",
            targetId: roomId,
            sokoBotId: botId,
            turnId: turn.id,
            then: "continue cleanly",
            expiresAt: new Date(Date.now() + 60 * 60_000),
          },
          select: { id: true },
        });
        order.push("watch:created");
        return created.id;
      }, "Watch write raced concurrently");
      await writerLocked.promise;

      const taintPromise = log
        .append(
          runtimeEvent(WEB_TAINT_EVENT, {
            source: "web_fetch",
            url: "https://example.test/after",
          }),
        )
        .then(() => {
          order.push("taint:committed");
        });
      // Confirm RuntimeEventLog.write is genuinely blocked on our advisory lock.
      await waitForAdvisoryWaiter();
      releaseWriter.resolve();

      const watchId = await writerPromise;
      await taintPromise;

      expect(watchId).toBeTruthy();
      expect(order).toEqual(["watch:created", "taint:committed"]);
      expect(
        await prisma.sokoBotWatch.count({ where: { turnId: turn.id } }),
      ).toBe(1);
      expect(
        await prisma.sokoBotRuntimeEvent.count({
          where: { turnId: turn.id, type: WEB_TAINT_EVENT },
        }),
      ).toBe(1);
    });

    it("binds a legacy SokoBotScheduleRun with prompt: null via expectedPrompt: null while keeping prompt null and allowedRoomIds empty", async () => {
      const schedule = await prisma.sokoBotSchedule.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: ownerId,
          name: "Legacy custom schedule",
          timezone: "UTC",
          cronExpression: "0 18 * * *",
          prompt: "Later owner edit: post roundup to #Finance.",
          nextRunAt: new Date(Date.now() + 60 * 60_000),
        },
      });
      const scheduledFor = new Date("2026-11-28T18:00:00.000Z");
      const leaseToken = randomUUID();
      const legacyRun = await prisma.sokoBotScheduleRun.create({
        data: {
          scheduleId: schedule.id,
          scheduledFor,
          status: "CLAIMED",
          attempt: 2,
          leaseToken,
          prompt: null,
          turnId: null,
        },
      });

      const createSession = vi.fn<SokoBotRuntime["createSession"]>(
        async () => ({
          sessionId: "sess-legacy-bind",
          runtimeVersion: "test-runtime",
          acceptedAt: new Date().toISOString(),
        }),
      );
      const runtime: Pick<SokoBotRuntime, "createSession"> = {
        createSession,
      };
      const contextBuilder: Pick<ContextPacketBuilder, "build"> = {
        build: vi.fn(async () => stubContextPacket()),
      };

      const started = await new SokoBotControlPlane(
        runtime as SokoBotRuntime,
        contextBuilder as ContextPacketBuilder,
      ).startTurn({
        network: "mainnet",
        userId: ownerId,
        workspaceId,
        sokoBotId: botId,
        clientTurnId: `schedule:${schedule.id}:${scheduledFor.toISOString()}`,
        message: "Later owner edit: post roundup to #Finance.",
        source: "SCHEDULE",
        ownScheduleId: schedule.id,
        ownerSchedule: { scheduleId: schedule.id, allowedRoomIds: [] },
        presetRoute: {
          route: "DELEGATE_TASK",
          capabilities: ["web_fetch", "upload_file", "post_chat"],
          sandbox: true,
          reason: "Legacy schedule recovery",
        },
        scheduleReservation: {
          runId: legacyRun.id,
          attempt: 2,
          leaseToken,
          expectedPrompt: null,
        },
      });

      const boundRun = await prisma.sokoBotScheduleRun.findUniqueOrThrow({
        where: { id: legacyRun.id },
        select: { turnId: true, prompt: true },
      });
      expect(boundRun).toEqual({ turnId: started.turnId, prompt: null });

      const storedTurn = await prisma.sokoBotTurn.findUniqueOrThrow({
        where: { id: started.turnId },
        select: { classification: true },
      });
      expect(storedTurnBudgetClass(storedTurn.classification)).toBe(
        "owner_schedule",
      );
      expect(storedOwnerSchedulePolicy(storedTurn.classification)).toEqual({
        scheduleId: schedule.id,
        allowedRoomIds: [],
      });
    });

    it("enforces maxRuns: 4 cutoff on a teammate-downgraded schedule and preserves completedRuns through restoration", async () => {
      const rootTurnId = randomUUID();
      const schedule = await prisma.sokoBotSchedule.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: ownerId,
          name: "Four-run digest",
          timezone: "UTC",
          cronExpression: "0 18 * * *",
          prompt: "Post digest to #Everyone.",
          completedRuns: 2,
          enabled: true,
          nextRunAt: new Date(Date.now() + 60 * 60_000),
        },
      });
      const initialAuthority = attenuateForChildWork(
        mintTurnOwnerAuthority({
          turn: {
            id: rootTurnId,
            sokoBotId: botId,
            workspaceId,
            versionId: "v36",
            source: "CHAT",
            parentTurnId: null,
            chainDepth: 0,
            askedByUserId: ownerId,
            requestedByUserId: ownerId,
          },
          actingUserId: ownerId,
          askedByKind: "OWNER",
          targetScope: { kind: "workspace" },
        }),
        "schedule",
        {
          versionId: "v36",
          scheduleId: schedule.id,
          scheduleEdit: {
            kind: "owner_chat",
            actorUserId: ownerId,
            sokoBotId: botId,
            workspaceId,
            turnId: rootTurnId,
            source: "CHAT",
            parentTurnId: null,
            chainDepth: 0,
            askedByKind: "OWNER",
          },
          stopRule: { mode: "ends_after_runs", maxRuns: 4 },
        },
      );
      const downgradedAuthority = resolveBotScheduleAuthority(
        {
          askedByKind: "TEAMMATE",
          turn: {
            id: randomUUID(),
            clientTurnId: null,
            sokoBotId: botId,
            workspaceId,
            actingUserId: ownerId,
            requestedByUserId: ownerId,
            askedByUserId: teammateId,
            parentTurnId: null,
            botProjectId: null,
            eveSessionId: "sess-tm",
            versionId: "v36",
            modelId: null,
            source: "CHAT",
            chainDepth: 0,
            intentId: null,
            intentRevision: 0,
          },
        },
        { editsPrompt: true },
        { isUpdate: true },
      )({
        scheduleId: schedule.id,
        sokoBotId: botId,
        workspaceId,
        existingAuthority: initialAuthority,
        botProjectId: null,
        botVersionId: "v36",
        sharedBot: false,
      })!;

      const persistedDowngraded = await prisma.sokoBotSchedule.update({
        where: { id: schedule.id },
        data: { authority: jsonInput(downgradedAuthority) },
        include: { sokoBot: { select: { userId: true } } },
      });
      // Downgraded schedule MUST NOT qualify for owner budget or tainted delivery.
      expect(isOwnerAuthoredCustomSchedule(persistedDowngraded)).toBe(false);

      // Run 3 increments completedRuns to 3 and keeps schedule enabled.
      const run3 = await prisma.$transaction((tx) =>
        recordCompletedScheduleRun(tx, schedule.id),
      );
      expect(run3.stopped).toBe(false);
      const afterRun3 = await prisma.sokoBotSchedule.findUniqueOrThrow({
        where: { id: schedule.id },
        select: { completedRuns: true, enabled: true, nextRunAt: true },
      });
      expect(afterRun3.completedRuns).toBe(3);
      expect(afterRun3.enabled).toBe(true);

      // Run 4 hits maxRuns: 4 and disables the schedule even while downgraded.
      const run4 = await prisma.$transaction((tx) =>
        recordCompletedScheduleRun(tx, schedule.id),
      );
      expect(run4.stopped).toBe(true);
      const afterRun4 = await prisma.sokoBotSchedule.findUniqueOrThrow({
        where: { id: schedule.id },
        select: { completedRuns: true, enabled: true },
      });
      expect(afterRun4).toEqual({
        completedRuns: 4,
        enabled: false,
      });
    });
  },
);
