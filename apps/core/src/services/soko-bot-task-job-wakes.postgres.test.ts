import { TaskStatus } from "@sokosumi/database";
import { ssrfSafeFetch } from "@sokosumi/net";
import type { RuntimeEvent } from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";
import { Hono } from "hono";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { getSokoBotRuntime } from "@/lib/soko-bot/factory";
import mountSyncEvents from "@/routes/sync/soko-bot-events/get";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import {
  PREPROD_WAKE_LOCK_TIMEOUT_MS,
  SOKO_EVENTS_SYNC_KEY,
  SokoBotEventsSyncService,
} from "@/services/soko-bot-events-sync.service";
import { findAttentionItems } from "@/services/soko-bot-proactive.service";
import { SokoBotTaskboardSyncService } from "@/services/soko-bot-taskboard-sync.service";
import { syncTaskInterest } from "@/services/task-interest-delivery.service";
import { expectCoreLog } from "@/test/core-log";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import {
  decisionSellerResponse,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import { delegation, link, net, shared } from "@/test-fixtures/delegation-job";

vi.mock("@vercel/functions", async (original) => ({
  ...(await original<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
vi.mock("@sokosumi/net", async (original) => ({
  ...(await original<typeof import("@sokosumi/net")>()),
  ssrfSafeFetch: vi.fn(),
}));
vi.mock("@/helpers/job-purchase-registration", () => ({
  registerJobPurchase: async () => {},
}));
vi.mock("@/helpers/billing-notifications", async (original) => ({
  ...(await original<typeof import("@/helpers/billing-notifications")>()),
  notifyLowBalanceAfterCharge: async () => {},
}));
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);
vi.mock("@/lib/soko-bot/route-outcome", async (original) => ({
  ...(await original<typeof import("@/lib/soko-bot/route-outcome")>()),
  logSokoBotRouteOutcome: async () => {},
}));

const flag = vi.hoisted(() => ({
  on: process.env.DATABASE_SCHEMA_PREPROD === "preprod",
}));

vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => flag.on,
    canUsePreprodInWorkspace: (
      ...args: Parameters<typeof network.canUsePreprodInWorkspace>
    ) => (flag.on ? network.canUsePreprodInWorkspace(...args) : false),
    networksThatAreOn: () => (flag.on ? network.NETWORKS : ["mainnet"]),
    requireNetworkOn: (value: unknown) =>
      flag.on ? network.requireNetwork(value) : network.requireNetworkOn(value),
  };
});

vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});

describe.runIf(
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && onSplitLayout,
)("Task and Preprod Job wake eligibility and lock independence", () => {
  let db: Client;
  let blocker: Client;
  let world: Awaited<ReturnType<typeof seedDecisionJob>>;
  let other: Awaited<ReturnType<typeof seedDecisionJob>>;

  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    blocker = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await blocker.connect();
    other = await seedDecisionJob(db);
  });

  beforeEach(async () => {
    flag.on = true;
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    world = await seedDecisionJob(db);
    await prisma.user.update({
      where: { id: world.ids.user },
      data: { preprodEnabled: true },
    });
    await prisma.lock.deleteMany({
      where: {
        key: { in: ["soko-bot-events-sync", "preprod:soko-bot-events-sync"] },
      },
    });
    await db.query(
      `DELETE FROM ${shared("sync_metadata")} WHERE key LIKE '%soko-events-v2%' OR key LIKE 'soko-taskboard-v2:%' OR key IN ('network-pause:preprod', 'network-generation:preprod')`,
    );
    await db.query(
      `INSERT INTO ${shared("sync_metadata")} (id, key, "cursorId", "lastSyncedAt", "updatedAt")
       VALUES ($1, 'network-pause:preprod', 'open', now(), now()),
              ($2, 'network-generation:preprod', '1', now(), now())`,
      [uuidv7(), uuidv7()],
    );
    return () => world.cleanup();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      await prisma.lock.deleteMany({
        where: {
          key: { in: ["soko-bot-events-sync", "preprod:soko-bot-events-sync"] },
        },
      });
      await db?.query(
        `DELETE FROM ${shared("sync_metadata")} WHERE key LIKE '%soko-events-v2%' OR key LIKE 'soko-taskboard-v2:%' OR key IN ('network-pause:preprod', 'network-generation:preprod')`,
      );
      await other?.cleanup();
    } finally {
      await blocker?.end();
      await db?.end();
      await prisma.$disconnect();
    }
  });

  async function seedTaskWithEvent(
    opts: {
      workspaceId?: string;
      ownerId?: string;
      visibility?: "PUBLIC" | "PRIVATE";
      archivedAt?: Date | null;
      status?: TaskStatus;
    } = {},
  ) {
    const t = await prisma.task.create({
      data: {
        workspaceId: opts.workspaceId ?? world.ids.workspace,
        ownerId: opts.ownerId ?? world.ids.user,
        name: "Delegated Task",
        status: opts.status ?? TaskStatus.INPUT_REQUIRED,
        visibility: opts.visibility ?? "PUBLIC",
        archivedAt: opts.archivedAt ?? null,
      },
    });
    const ev = await prisma.taskEvent.create({
      data: {
        taskId: t.id,
        status: opts.status ?? TaskStatus.INPUT_REQUIRED,
        comment: "Needs review",
        createdAt: new Date(Date.now() + 5_000),
      },
    });
    return { task: t, event: ev };
  }

  it("enforces Preprod Job owner, workspace, and private parent-Task vetoes on Preprod-tagged Task duals while keeping Task-only and allowed duals eligible once", async () => {
    const preprodDb = createNetworkScope("preprod").networkDb;
    const cleanups: Array<() => Promise<unknown>> = [];

    try {
      // 1. Allowed Preprod-tagged Task-only row
      const taskOnly = await seedTaskWithEvent();
      cleanups.push(() =>
        prisma.task.deleteMany({ where: { id: taskOnly.task.id } }),
      );
      const taskOnlyDel = uuidv7();
      await db.query(
        `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
         VALUES ($1, now(), $2, 'call:task-only', 'TASK', 'create_task', 'preprod', 1, $3, 'accepted')`,
        [taskOnlyDel, world.ids.turn, taskOnly.task.id],
      );

      // 2. Allowed dual (Task + Preprod Job owned by world.ids.user in world.ids.workspace with visible parent Task)
      const allowedParent = await prisma.task.create({
        data: {
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
          name: "Visible Parent",
          status: TaskStatus.RUNNING,
          visibility: "PRIVATE",
        },
      });
      cleanups.push(() =>
        prisma.task.deleteMany({ where: { id: allowedParent.id } }),
      );
      const allowedDualTask = await seedTaskWithEvent();
      cleanups.push(() =>
        prisma.task.deleteMany({ where: { id: allowedDualTask.task.id } }),
      );
      const allowedJob = await preprodDb.job.create({
        data: {
          agentId: world.ids.agent,
          agentJobId: `allowed-${uuidv7()}`,
          jobType: "FREE",
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
          taskId: allowedParent.id,
        },
      });
      cleanups.push(() =>
        preprodDb.job.deleteMany({ where: { id: allowedJob.id } }),
      );
      const allowedDualDel = uuidv7();
      await db.query(
        `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
         VALUES ($1, now(), $2, 'call:dual-ok', 'TASK', 'create_task', 'preprod', 1, $3, 'accepted')`,
        [allowedDualDel, world.ids.turn, allowedDualTask.task.id],
      );
      await db.query(
        `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
        [allowedDualDel, allowedJob.id],
      );

      // 3. Denied duals: (a) wrong Preprod Job owner, (b) wrong Preprod Job workspace, (c) private parent Task owned by someone else,
      // plus Task-level denials: (d) archived Task, (e) private Task owned by someone else.
      const deniedTaskIds: Record<string, string> = {};
      for (const reason of [
        "wrong_job_owner",
        "wrong_job_workspace",
        "private_parent_task",
        "archived_task",
        "private_task",
      ] as const) {
        const dt = await seedTaskWithEvent({
          archivedAt: reason === "archived_task" ? new Date() : null,
          visibility: reason === "private_task" ? "PRIVATE" : "PUBLIC",
          ownerId: reason === "private_task" ? other.ids.user : world.ids.user,
        });
        deniedTaskIds[reason] = dt.task.id;
        cleanups.push(() =>
          prisma.task.deleteMany({ where: { id: dt.task.id } }),
        );

        let parentId: string | null = null;
        if (reason === "private_parent_task") {
          const pt = await prisma.task.create({
            data: {
              workspaceId: world.ids.workspace,
              ownerId: other.ids.user,
              name: "Hidden Parent",
              status: TaskStatus.RUNNING,
              visibility: "PRIVATE",
            },
          });
          parentId = pt.id;
          cleanups.push(() => prisma.task.deleteMany({ where: { id: pt.id } }));
        }

        const dj = await preprodDb.job.create({
          data: {
            agentId: world.ids.agent,
            agentJobId: `denied-${reason}-${uuidv7()}`,
            jobType: "FREE",
            workspaceId:
              reason === "wrong_job_workspace"
                ? other.ids.workspace
                : world.ids.workspace,
            ownerId:
              reason === "wrong_job_owner" ? other.ids.user : world.ids.user,
            taskId: parentId,
          },
        });
        cleanups.push(() => preprodDb.job.deleteMany({ where: { id: dj.id } }));

        const delId = uuidv7();
        await db.query(
          `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
           VALUES ($1, now(), $2, $3, 'TASK', 'create_task', 'preprod', 1, $4, 'accepted')`,
          [delId, world.ids.turn, `call:${reason}`, dt.task.id],
        );
        await db.query(
          `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
          [delId, dj.id],
        );
      }

      const wakes: Array<Record<string, unknown>> = [];
      const startSpy = vi
        .spyOn(sokoBotControlPlane, "startTurn")
        .mockImplementation(async (args) => {
          wakes.push(args as unknown as Record<string, unknown>);
          return { turnId: uuidv7(), status: "RUNNING" } as never;
        });
      try {
        await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
          sokoBotId: world.ids.bot,
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        });
      } finally {
        startSpy.mockRestore();
      }

      // One batched Mainnet wake turn for the bot containing ONLY taskOnly and allowedDualTask (none of the 5 denied duals/Tasks)!
      expect(wakes).toHaveLength(1);
      const combinedMessage = wakes.map((w) => String(w.message)).join("\n");
      expect(combinedMessage).toContain(taskOnly.task.id);
      expect(combinedMessage).toContain(allowedDualTask.task.id);
      for (const [reason, badId] of Object.entries(deniedTaskIds)) {
        expect(combinedMessage, reason).not.toContain(badId);
      }
      for (const w of wakes) {
        expect(w.network ?? "mainnet").toBe("mainnet");
      }
    } finally {
      for (const fn of cleanups.reverse()) await fn();
    }
  });

  it("keeps ordinary Mainnet pages, wakes, and cursors independent of Preprod ACCESS EXCLUSIVE locks even on a mixed database, and resumes held Preprod-tagged Task work once after release", async () => {
    const mainnetTask = await seedTaskWithEvent();
    const preprodTaggedTask = await seedTaskWithEvent();
    const preprodDb = createNetworkScope("preprod").networkDb;
    const preprodJob = await preprodDb.job.create({
      data: {
        agentId: world.ids.agent,
        agentJobId: `lock-dual-${uuidv7()}`,
        jobType: "FREE",
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
      },
    });

    // Give preprodTaggedTask a smaller UUIDv7 delegation ID than mainnetTask so it sits BEFORE mainnetTask in keyset order,
    // and pad page 1 to BATCH_SIZE (500) Preprod-tagged Task rows so advancing the Preprod Task cursor during a lock timeout would skip earlyId!
    const earlyId = "01900000-0000-7000-8000-000000000001";
    const laterId = "019fffff-ffff-7000-8000-000000000002";
    const lockFillerTask = await prisma.task.create({
      data: {
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
        name: "Lock Page Filler",
        status: TaskStatus.RUNNING,
      },
    });
    const lockFillerIds = Array.from(
      { length: 499 },
      (_, i) => `01900000-0000-7000-8000-${String(i + 10).padStart(12, "0")}`,
    );
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, now(), $3, 'call:preprod-dual', 'TASK', 'create_task', 'preprod', 1, $4, 'accepted'),
              ($2, now(), $3, 'call:mainnet-task', 'TASK', 'create_task', 'mainnet', NULL, $5, 'accepted')`,
      [
        earlyId,
        laterId,
        world.ids.turn,
        preprodTaggedTask.task.id,
        mainnetTask.task.id,
      ],
    );
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       SELECT u, now(), $2, 'lock-filler:' || u::text, 'TASK', 'create_task', 'preprod', 1, $3, 'accepted'
       FROM unnest($1::uuid[]) AS u`,
      [lockFillerIds, world.ids.turn, lockFillerTask.id],
    );
    await db.query(
      `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
      [earlyId, preprodJob.id],
    );

    async function recordAndMarkSeen(
      target: string[],
      args: {
        message?: string;
        eventBatch?: Array<{
          status: string;
          eventId: string;
          delegationEventAt?: Date;
          delegationIds?: string[];
        }>;
      },
    ) {
      target.push(String(args.message));
      for (const occurrence of args.eventBatch ?? []) {
        await prisma.sokoBotDelegation.updateMany({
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
      return { turnId: uuidv7(), status: "RUNNING" } as never;
    }

    const wakesPhase1: string[] = [];
    const wakesPhase2: string[] = [];
    const startSpy = vi
      .spyOn(sokoBotControlPlane, "startTurn")
      .mockImplementation((args) =>
        recordAndMarkSeen(wakesPhase1, args as never),
      );

    let probeBlocked: Client | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query(
        `LOCK TABLE ${net("preprod", "Job")}, ${link("preprod")} IN ACCESS EXCLUSIVE MODE`,
      );

      probeBlocked = new Client({ connectionString: process.env.DATABASE_URL });
      await probeBlocked.connect();
      const blockedControl = probeBlocked
        .query(`SELECT count(*) FROM ${link("preprod")}`)
        .catch(() => null);
      let blocking: number[] = [];
      for (let i = 0; i < 50 && blocking.length === 0; i++) {
        const r = await db.query<{ pids: number[] }>(
          `SELECT pg_blocking_pids(pid) AS pids FROM pg_stat_activity WHERE query LIKE '%soko_bot_delegation_job%' AND pid <> pg_backend_pid()`,
        );
        blocking = r.rows.flatMap((row) => row.pids);
        if (blocking.length === 0)
          await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocking.length).toBeGreaterThan(0);

      // Run unscoped syncDelegatedWork while Preprod tables hold ACCESS EXCLUSIVE!
      // Mainnet Task wake AND Mainnet cursor MUST advance without waiting for Preprod!
      const syncDuringLock = (async () => {
        const svc = new SokoBotEventsSyncService();
        await svc.syncDelegatedWork({
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        });
        await svc.syncPreprodDelegatedWork({
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        });
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          syncDuringLock,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(new Error("Mainnet wake sync waited on Preprod lock")),
              2_500,
            );
          }),
        ]);
      } catch (err) {
        await blocker.query("ROLLBACK").catch(() => {});
        await blockedControl;
        await syncDuringLock.catch(() => {});
        throw err;
      } finally {
        clearTimeout(timer);
      }

      expect(wakesPhase1.some((m) => m.includes(mainnetTask.task.id))).toBe(
        true,
      );
      expect(
        wakesPhase1.some((m) => m.includes(preprodTaggedTask.task.id)),
      ).toBe(false);

      const cursorsDuringLock = await db.query<{
        key: string;
        cursorId: string | null;
      }>(
        `SELECT key, "cursorId" FROM ${shared("sync_metadata")} WHERE key = $1`,
        [SOKO_EVENTS_SYNC_KEY],
      );
      expect(cursorsDuringLock.rows).toHaveLength(1);

      // Release Preprod lock and run next tick: preprodTaggedTask resumes from its unconsumed cursor and wakes ONCE!
      await blocker.query("ROLLBACK");
      await blockedControl;

      startSpy.mockImplementation((args) =>
        recordAndMarkSeen(wakesPhase2, args as never),
      );
      await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
      expect(
        wakesPhase2.filter((m) => m.includes(preprodTaggedTask.task.id)),
      ).toHaveLength(1);
      expect(wakesPhase2.some((m) => m.includes(mainnetTask.task.id))).toBe(
        false,
      );

      // Third tick wakes neither again!
      wakesPhase2.length = 0;
      await new SokoBotEventsSyncService().syncDelegatedWork({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
      await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
      expect(wakesPhase2).toHaveLength(0);
    } finally {
      startSpy.mockRestore();
      await blocker.query("ROLLBACK").catch(() => {});
      await probeBlocked?.end().catch(() => {});
      await db.query(`DELETE FROM ${delegation} WHERE id = ANY($1::uuid[])`, [
        [earlyId, laterId, ...lockFillerIds],
      ]);
      await preprodDb.job.deleteMany({ where: { id: preprodJob.id } });
      await prisma.task.deleteMany({
        where: {
          id: {
            in: [
              mainnetTask.task.id,
              preprodTaggedTask.task.id,
              lockFillerTask.id,
            ],
          },
        },
      });
    }
  });

  it("reads Task event and Preprod Job rights in one statement snapshot, preserves 500-row Mainnet page capacity, and tests W1 retry on a Task-bearing failed reservation", async () => {
    const preprodDb = createNetworkScope("preprod").networkDb;
    const snapTask = await seedTaskWithEvent();
    const snapJob = await preprodDb.job.create({
      data: {
        agentId: world.ids.agent,
        agentJobId: `snap-${uuidv7()}`,
        jobType: "FREE",
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
      },
    });
    const snapDel = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, now(), $2, 'call:snap', 'TASK', 'create_task', 'preprod', 1, $3, 'accepted')`,
      [snapDel, world.ids.turn, snapTask.task.id],
    );
    await db.query(
      `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1, 'preprod', $2)`,
      [snapDel, snapJob.id],
    );

    // Seed 505 Preprod-tagged Task delegations before a Mainnet Task delegation to verify Mainnet's 500-row page is not starved!
    const bulkIds: string[] = [];
    const fillerTask = await prisma.task.create({
      data: {
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
        name: "Filler",
        status: TaskStatus.RUNNING,
      },
    });
    for (let i = 0; i < 505; i++) {
      bulkIds.push(
        `01910000-0000-7000-8000-${String(i + 1).padStart(12, "0")}`,
      );
    }
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       SELECT u, now(), $2, 'bulk:' || u::text, 'TASK', 'create_task', 'preprod', 1, $3, 'accepted'
       FROM unnest($1::uuid[]) AS u`,
      [bulkIds, world.ids.turn, fillerTask.id],
    );
    const tailMainnetTask = await seedTaskWithEvent();
    const tailDel = "019f0000-0000-7000-8000-000000000999";
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "taskId", outcome)
       VALUES ($1, now(), $2, 'call:tail-mainnet', 'TASK', 'create_task', 'mainnet', $3, 'accepted')`,
      [tailDel, world.ids.turn, tailMainnetTask.task.id],
    );

    const wakes: string[] = [];
    const startSpy = vi
      .spyOn(sokoBotControlPlane, "startTurn")
      .mockImplementation(async (args) => {
        wakes.push(String((args as { message?: string }).message));
        return { turnId: uuidv7(), status: "RUNNING" } as never;
      });

    try {
      // Single unscoped tick reaches tailMainnetTask on the very first Mainnet page despite 505 earlier Preprod-tagged Task rows!
      await new SokoBotEventsSyncService().syncDelegatedWork({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
      expect(wakes.some((m) => m.includes(tailMainnetTask.task.id))).toBe(true);

      // Bot-scoped scan loops all Preprod-tagged Task pages (> 500 rows) to completion in one call!
      wakes.length = 0;
      await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
        sokoBotId: world.ids.bot,
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
      expect(wakes.some((m) => m.includes(snapTask.task.id))).toBe(true);

      // Interrupted unscoped scan: stop mid-page before second Preprod-tagged Task wakes -> cursor is NOT consumed, next tick finishes!
      const intTask1 = await seedTaskWithEvent();
      const intTask2 = await seedTaskWithEvent();
      const intDel1 = "01900000-0000-7000-8000-000000000001";
      const intDel2 = "01900000-0000-7000-8000-000000000002";
      const otherTurn = await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: other.ids.bot,
          workspaceId: other.ids.workspace,
          requestedByUserId: other.ids.user,
          source: "CHAT",
          status: "COMPLETED",
          network: "preprod",
          preprodGeneration: 1,
          clientTurnId: `int-wake:${uuidv7()}`,
          userMessage: "Other bot wake",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
        },
      });
      const intTaskOther = await seedTaskWithEvent({
        workspaceId: other.ids.workspace,
        ownerId: other.ids.user,
      });
      try {
        await db.query(
          `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
         VALUES ($1, now(), $3, 'call:int1', 'TASK', 'create_task', 'preprod', 1, $4, 'accepted'),
                ($2, now(), $5, 'call:int2', 'TASK', 'create_task', 'preprod', 1, $6, 'accepted')`,
          [
            intDel1,
            intDel2,
            world.ids.turn,
            intTask1.task.id,
            otherTurn.id,
            intTaskOther.task.id,
          ],
        );
        await db.query(
          `UPDATE ${shared("sync_metadata")} SET "cursorId" = NULL WHERE key = 'preprod:soko-events-v2:task'`,
        );
        wakes.length = 0;
        let abortAfterFirstWake = false;
        startSpy.mockImplementation(async (args) => {
          const msg = String((args as { message?: string }).message);
          wakes.push(msg);
          if (msg.includes(intTask1.task.id)) abortAfterFirstWake = true;
          return { turnId: uuidv7(), status: "RUNNING" } as never;
        });
        await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
          abortSignal: new AbortController().signal,
          shouldContinue: () => !abortAfterFirstWake,
        });
        expect(wakes.some((m) => m.includes(intTask1.task.id))).toBe(true);
        expect(wakes.some((m) => m.includes(intTaskOther.task.id))).toBe(false);
        // Mark intDel1 seen and resume unscoped tick -> intTaskOther is NOT lost and wakes now!
        await prisma.sokoBotDelegation.update({
          where: { id: intDel1 },
          data: {
            lastSeenStatus: TaskStatus.INPUT_REQUIRED,
            lastSeenEventId: intTask1.event.id,
            lastSeenEventAt: intTask1.event.createdAt,
          },
        });
        abortAfterFirstWake = false;
        wakes.length = 0;
        startSpy.mockImplementation(async (args) => {
          wakes.push(String((args as { message?: string }).message));
          return { turnId: uuidv7(), status: "RUNNING" } as never;
        });
        await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        });
        expect(wakes.some((m) => m.includes(intTaskOther.task.id))).toBe(true);

        // Verify Preprod-off invariant: syncDelegatedWork with Preprod off issues zero Preprod statements!
        flag.on = false;
        const offRec = recordStatements();
        try {
          await new SokoBotEventsSyncService().syncDelegatedWork({
            abortSignal: new AbortController().signal,
            shouldContinue: () => true,
          });
          await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
            abortSignal: new AbortController().signal,
            shouldContinue: () => true,
          });
          offRec.restore();
          const inspectStatements = networkStatementInspector();
          await inspectStatements(offRec, "mainnet");
        } finally {
          offRec.restore();
          flag.on = true;
        }
      } finally {
        await db.query(`DELETE FROM ${delegation} WHERE id IN ($1, $2)`, [
          intDel1,
          intDel2,
        ]);
        await prisma.task.deleteMany({
          where: {
            id: {
              in: [intTask1.task.id, intTask2.task.id, intTaskOther.task.id],
            },
          },
        });
        await prisma.sokoBotTurn.deleteMany({ where: { id: otherTurn.id } });
      }

      // Test W1 retry on a pre-existing Task-bearing failed reservation (30-4b-brief.md:50):
      const hire = await world.decision("hire_agent", "PENDING");
      await prisma.sokoBotDelegation.create({
        data: {
          ...hire.key,
          kind: "JOB",
          action: "hire_agent",
          outcome: "failed",
          network: "mainnet",
          taskId: fillerTask.id,
        },
      });
      vi.mocked(ssrfSafeFetch).mockImplementationOnce(async (url, init) =>
        decisionSellerResponse(world.ids.agent, url, init?.body),
      );
      const resolved = await hire.resolve();
      expect(resolved.status).toBe("ACCEPTED");
      const preserved = await hire.reservation();
      expect(preserved).toMatchObject({
        outcome: "accepted",
        taskId: fillerTask.id,
      });
      expect(await hire.links()).toHaveLength(1);
    } finally {
      startSpy.mockRestore();
      await db.query(`DELETE FROM ${delegation} WHERE id = ANY($1::uuid[])`, [
        [...bulkIds, snapDel, tailDel],
      ]);
      await preprodDb.job.deleteMany({ where: { id: snapJob.id } });
      await prisma.task.deleteMany({
        where: {
          id: {
            in: [snapTask.task.id, fillerTask.id, tailMainnetTask.task.id],
          },
        },
      });
    }
  });

  it("never produces a mixed-time wake when TaskEvent and Preprod Job rights change atomically between statement snapshots", async () => {
    const preprodDb = createNetworkScope("preprod").networkDb;

    // dualA catches Job-first -> Task-second split snapshots:
    // Before commit: Job owned by world.ids.user, no TaskEvent -> 0 wakes.
    // After commit: TaskEvent exists, Job owned by other.ids.user -> 0 wakes.
    const taskA = await prisma.task.create({
      data: {
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
        name: "Dual A",
        status: TaskStatus.RUNNING,
        visibility: "PUBLIC",
      },
    });
    const jobA = await preprodDb.job.create({
      data: {
        agentId: world.ids.agent,
        agentJobId: `mix-a-${uuidv7()}`,
        jobType: "FREE",
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
      },
    });
    const delA = uuidv7();

    // dualB catches Task-first -> Job-second split snapshots:
    // Before commit: unarchived Task with INPUT_REQUIRED event, Job owned by other.ids.user -> 0 wakes.
    // After commit: Job owned by world.ids.user, Task archived -> 0 wakes.
    const dualB = await seedTaskWithEvent();
    const jobB = await preprodDb.job.create({
      data: {
        agentId: world.ids.agent,
        agentJobId: `mix-b-${uuidv7()}`,
        jobType: "FREE",
        workspaceId: world.ids.workspace,
        ownerId: other.ids.user,
      },
    });
    const delB = uuidv7();

    // dualC catches `lastSeenEventAt !== null` split snapshots:
    // Before commit (T1): Job owned by world.ids.user, Task has unactionable RUNNING event after lastSeenEventAt -> 0 wakes.
    // After commit (T2): Job moved to other.ids.user, Task gets new INPUT_REQUIRED event -> 0 wakes.
    const t0 = new Date(Date.now() + 2_000);
    const t1 = new Date(Date.now() + 4_000);
    const taskC = await prisma.task.create({
      data: {
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
        name: "Dual C",
        status: TaskStatus.RUNNING,
        visibility: "PUBLIC",
      },
    });
    const evC0 = await prisma.taskEvent.create({
      data: {
        taskId: taskC.id,
        status: TaskStatus.RUNNING,
        comment: "Baseline event",
        createdAt: t0,
      },
    });
    await prisma.taskEvent.create({
      data: {
        taskId: taskC.id,
        status: TaskStatus.RUNNING,
        comment: "Progress note",
        createdAt: t1,
      },
    });
    const jobC = await preprodDb.job.create({
      data: {
        agentId: world.ids.agent,
        agentJobId: `mix-c-${uuidv7()}`,
        jobType: "FREE",
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
      },
    });
    const delC = uuidv7();

    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome, "lastSeenStatus", "lastSeenEventId", "lastSeenEventAt")
       VALUES ($1, now(), $4, 'call:mix-a', 'TASK', 'create_task', 'preprod', 1, $5, 'accepted', NULL, NULL, NULL),
              ($2, now(), $4, 'call:mix-b', 'TASK', 'create_task', 'preprod', 1, $6, 'accepted', NULL, NULL, NULL),
              ($3, now(), $4, 'call:mix-c', 'TASK', 'create_task', 'preprod', 1, $7, 'accepted', 'RUNNING', $8, $9)`,
      [
        delA,
        delB,
        delC,
        world.ids.turn,
        taskA.id,
        dualB.task.id,
        taskC.id,
        evC0.id,
        t0,
      ],
    );
    await db.query(
      `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId")
       VALUES ($1, 'preprod', $4), ($2, 'preprod', $5), ($3, 'preprod', $6)`,
      [delA, delB, delC, jobA.id, jobB.id, jobC.id],
    );

    const wakes: string[] = [];
    const startSpy = vi
      .spyOn(sokoBotControlPlane, "startTurn")
      .mockImplementation(async (args) => {
        wakes.push(String((args as { message?: string }).message));
        return { turnId: uuidv7(), status: "RUNNING" } as never;
      });

    const execute = Client.prototype.query;
    let armedClient: Client | undefined;
    let injected = false;
    const querySpy = vi
      .spyOn(Client.prototype, "query")
      .mockImplementation(function (this: Client, ...args: unknown[]) {
        if (this === db || this === blocker) {
          return execute.apply(this, args as never);
        }
        const sql =
          typeof args[0] === "string"
            ? args[0]
            : ((args[0] as { text?: string })?.text ?? "");
        const res = Promise.resolve(execute.apply(this, args as never));
        if (
          !injected &&
          sql.includes(
            `SET LOCAL lock_timeout = '${PREPROD_WAKE_LOCK_TIMEOUT_MS}ms'`,
          )
        ) {
          armedClient = this;
          return res;
        }
        if (!injected && this === armedClient && sql.includes("SELECT")) {
          injected = true;
          return res.then(async (val) => {
            await db.query("BEGIN");
            await db.query(
              `UPDATE ${shared("task")} SET status = 'INPUT_REQUIRED' WHERE id = $1`,
              [taskA.id],
            );
            await db.query(
              `INSERT INTO ${shared("taskEvent")} (id, "createdAt", "updatedAt", "taskId", status, comment)
               VALUES ($1, now() + interval '10 seconds', now(), $2, 'INPUT_REQUIRED', 'Mixed check')`,
              [uuidv7(), taskA.id],
            );
            await db.query(
              `UPDATE ${net("preprod", "Job")} SET "ownerId" = $1 WHERE id = $2`,
              [other.ids.user, jobA.id],
            );
            await db.query(
              `UPDATE ${shared("task")} SET "archivedAt" = now() WHERE id = $1`,
              [dualB.task.id],
            );
            await db.query(
              `UPDATE ${net("preprod", "Job")} SET "ownerId" = $1 WHERE id = $2`,
              [world.ids.user, jobB.id],
            );
            await db.query(
              `UPDATE ${net("preprod", "Job")} SET "ownerId" = $1 WHERE id = $2`,
              [other.ids.user, jobC.id],
            );
            await db.query(
              `INSERT INTO ${shared("taskEvent")} (id, "createdAt", "updatedAt", "taskId", status, comment)
               VALUES ($1, now() + interval '20 seconds', now(), $2, 'INPUT_REQUIRED', 'Late event C')`,
              [uuidv7(), taskC.id],
            );
            await db.query("COMMIT");
            return val;
          }) as never;
        }
        return res as never;
      });

    try {
      await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
        sokoBotId: world.ids.bot,
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
      expect(injected).toBe(true);
      expect(wakes).toHaveLength(0);
    } finally {
      querySpy.mockRestore();
      startSpy.mockRestore();
      await db.query("ROLLBACK").catch(() => {});
      await db.query(`DELETE FROM ${delegation} WHERE id IN ($1, $2, $3)`, [
        delA,
        delB,
        delC,
      ]);
      await preprodDb.job.deleteMany({
        where: { id: { in: [jobA.id, jobB.id, jobC.id] } },
      });
      await prisma.task.deleteMany({
        where: { id: { in: [taskA.id, dualB.task.id, taskC.id] } },
      });
    }
  });

  it("wakes Mainnet Tasks while Preprod is paused or at a new generation and withholds every Preprod Task, Task+Job dual, and Job wake until open", async () => {
    const preprodDb = createNetworkScope("preprod").networkDb;
    const cleanups: Array<() => Promise<unknown>> = [];

    const runEventsCron = async () => {
      await prisma.lock.deleteMany({
        where: {
          key: { in: ["soko-bot-events-sync", "preprod:soko-bot-events-sync"] },
        },
      });
      const cronApp = new Hono();
      mountSyncEvents(cronApp);
      const drain = async () => {
        let idx = seen;
        while (idx < vi.mocked(waitUntil).mock.calls.length) {
          const batch = vi
            .mocked(waitUntil)
            .mock.calls.slice(idx)
            .map(([p]) => p);
          idx = vi.mocked(waitUntil).mock.calls.length;
          await Promise.all(batch);
        }
      };
      let seen = vi.mocked(waitUntil).mock.calls.length;
      const res = await cronApp.request("/soko-bot-events", {
        headers: { authorization: "Bearer test-cron-secret" },
      });
      await drain();
      seen = vi.mocked(waitUntil).mock.calls.length;
      const preRes = await cronApp.request("/preprod/soko-bot-events", {
        headers: { authorization: "Bearer test-cron-secret" },
      });
      await drain();
      expect(preRes.status).toBe(200);
      return res;
    };

    try {
      await prisma.sokoBot.update({
        where: { id: world.ids.bot },
        data: { name: "Atlas", followWholeBoard: true },
      });

      const mainnetTask = await seedTaskWithEvent();
      cleanups.push(() =>
        prisma.task.deleteMany({ where: { id: mainnetTask.task.id } }),
      );
      const mainnetCommentTask = await prisma.task.create({
        data: {
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
          name: "Mainnet Comment Task",
          status: TaskStatus.RUNNING,
          visibility: "PUBLIC",
        },
      });
      cleanups.push(() =>
        prisma.task.deleteMany({ where: { id: mainnetCommentTask.id } }),
      );
      await prisma.taskEvent.create({
        data: {
          taskId: mainnetCommentTask.id,
          comment: "@Atlas please check this Mainnet update",
          createdAt: new Date(Date.now() + 5_000),
        },
      });

      const preprodTaskOnly = await seedTaskWithEvent();
      cleanups.push(() =>
        prisma.task.deleteMany({ where: { id: preprodTaskOnly.task.id } }),
      );
      await prisma.taskEvent.create({
        data: {
          taskId: preprodTaskOnly.task.id,
          comment: "@Atlas Preprod comment while paused",
          createdAt: new Date(Date.now() + 6_000),
        },
      });

      const preprodDualTask = await seedTaskWithEvent();
      cleanups.push(() =>
        prisma.task.deleteMany({ where: { id: preprodDualTask.task.id } }),
      );
      const preprodDualJob = await preprodDb.job.create({
        data: {
          agentId: world.ids.agent,
          agentJobId: `paused-dual-${uuidv7()}`,
          jobType: "FREE",
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
        },
      });
      cleanups.push(() =>
        preprodDb.job.deleteMany({ where: { id: preprodDualJob.id } }),
      );

      const preprodOnlyJob = await preprodDb.job.create({
        data: {
          agentId: world.ids.agent,
          agentJobId: `paused-job-${uuidv7()}`,
          jobType: "FREE",
          workspaceId: world.ids.workspace,
          ownerId: world.ids.user,
        },
      });
      cleanups.push(() =>
        preprodDb.job.deleteMany({ where: { id: preprodOnlyJob.id } }),
      );
      await preprodDb.jobEvent.create({
        data: {
          jobId: preprodOnlyJob.id,
          status: "AWAITING_INPUT",
          createdAt: new Date(Date.now() + 5_000),
        },
      });

      const mainDel = uuidv7();
      const mainCommentDel = uuidv7();
      const preTaskDel = uuidv7();
      const preDualDel = uuidv7();
      const preJobDel = uuidv7();
      cleanups.push(async () => {
        await db.query(`DELETE FROM ${delegation} WHERE id = ANY($1::uuid[])`, [
          [mainDel, mainCommentDel, preTaskDel, preDualDel, preJobDel],
        ]);
      });

      await db.query(
        `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
         VALUES ($1, now(), $6, 'call:pause-main', 'TASK', 'create_task', 'mainnet', NULL, $7, 'accepted'),
                ($2, now(), $6, 'call:pause-main-comment', 'TASK', 'create_task', 'mainnet', NULL, $8, 'accepted'),
                ($3, now(), $6, 'call:pause-pre-task', 'TASK', 'create_task', 'preprod', 1, $9, 'accepted'),
                ($4, now(), $6, 'call:pause-pre-dual', 'TASK', 'create_task', 'preprod', 1, $10, 'accepted'),
                ($5, now(), $6, 'call:pause-pre-job', 'JOB', 'hire_agent', 'preprod', 1, NULL, 'accepted')`,
        [
          mainDel,
          mainCommentDel,
          preTaskDel,
          preDualDel,
          preJobDel,
          world.ids.turn,
          mainnetTask.task.id,
          mainnetCommentTask.id,
          preprodTaskOnly.task.id,
          preprodDualTask.task.id,
        ],
      );
      await db.query(
        `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId")
         VALUES ($1, 'preprod', $2), ($3, 'preprod', $4)`,
        [preDualDel, preprodDualJob.id, preJobDel, preprodOnlyJob.id],
      );

      // Pause Preprod and run both bot-scoped syncDelegatedWork and full GET /sync/soko-bot-events cron.
      await db.query(
        `UPDATE ${shared("sync_metadata")} SET "cursorId" = 'paused' WHERE key = 'network-pause:preprod'`,
      );

      const pausedWakes: string[] = [];
      const startSpy = vi
        .spyOn(sokoBotControlPlane, "startTurn")
        .mockImplementation(async (args) => {
          const input = args as {
            message?: string;
            eventBatch?: Array<{
              status: string;
              eventId: string;
              entityId: string;
              purpose: string;
              delegationEventAt?: Date;
              delegationIds?: string[];
            }>;
          };
          pausedWakes.push(String(input.message));
          for (const occ of input.eventBatch ?? []) {
            if (occ.delegationIds?.length) {
              await prisma.sokoBotDelegation.updateMany({
                where: { id: { in: occ.delegationIds } },
                data: {
                  lastSeenStatus: occ.status,
                  lastSeenEventId: occ.eventId,
                  ...(occ.delegationEventAt !== undefined
                    ? { lastSeenEventAt: occ.delegationEventAt }
                    : {}),
                },
              });
            }
            await prisma.sokoBotEventInbox
              .create({
                data: {
                  botId: world.ids.bot,
                  turnId: world.ids.turn,
                  purpose: occ.purpose,
                  eventId: occ.eventId,
                  entityId: occ.entityId,
                },
              })
              .catch(() => null);
          }
          return { turnId: uuidv7(), status: "RUNNING" } as never;
        });

      try {
        const cronResPaused = await runEventsCron();
        expect(cronResPaused.status).toBe(200);
        await new SokoBotEventsSyncService().syncDelegatedWork({
          sokoBotId: world.ids.bot,
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        });
        await new SokoBotEventsSyncService().syncPreprodDelegatedWork({
          sokoBotId: world.ids.bot,
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
        });

        const pausedJoined = pausedWakes.join("\n");
        expect(pausedJoined).toContain(mainnetTask.task.id);
        expect(pausedJoined).not.toContain(preprodTaskOnly.task.id);
        expect(pausedJoined).not.toContain(preprodDualTask.task.id);
        expect(pausedJoined).not.toContain(preprodOnlyJob.id);

        const untouchedPreprodRows = await prisma.sokoBotDelegation.findMany({
          where: { id: { in: [preTaskDel, preDualDel, preJobDel] } },
          select: { lastSeenStatus: true, lastSeenEventId: true },
        });
        expect(untouchedPreprodRows).toEqual([
          { lastSeenStatus: null, lastSeenEventId: null },
          { lastSeenStatus: null, lastSeenEventId: null },
          { lastSeenStatus: null, lastSeenEventId: null },
        ]);

        // Unpause Preprod at generation 1: held Preprod Task, Task+Job dual, and Preprod Job all wake now.
        pausedWakes.length = 0;
        await db.query(
          `UPDATE ${shared("sync_metadata")} SET "cursorId" = 'open' WHERE key = 'network-pause:preprod'`,
        );
        const cronResOpen = await runEventsCron();
        expect(cronResOpen.status).toBe(200);
        const openJoined = pausedWakes.join("\n");
        expect(openJoined).toContain(preprodTaskOnly.task.id);
        expect(openJoined).toContain(preprodDualTask.task.id);
        expect(openJoined).toContain(preprodOnlyJob.id);
        expect(openJoined).not.toContain(mainnetTask.task.id);

        // Raise Preprod generation to 3: mixed Mainnet+Preprod Task wakes, while single-gen (1) and two-gen (1, 2) Preprod Tasks wait until open at 2.
        await db.query(
          `UPDATE ${shared("sync_metadata")} SET "cursorId" = '3' WHERE key = 'network-generation:preprod'`,
        );
        const gen2MainTask = await seedTaskWithEvent();
        cleanups.push(() =>
          prisma.task.deleteMany({ where: { id: gen2MainTask.task.id } }),
        );
        const mixedNetTask = await seedTaskWithEvent();
        cleanups.push(() =>
          prisma.task.deleteMany({ where: { id: mixedNetTask.task.id } }),
        );
        const gen1StalePreTask = await seedTaskWithEvent();
        cleanups.push(() =>
          prisma.task.deleteMany({ where: { id: gen1StalePreTask.task.id } }),
        );
        const twoGenPreTask = await seedTaskWithEvent();
        cleanups.push(() =>
          prisma.task.deleteMany({ where: { id: twoGenPreTask.task.id } }),
        );
        const gen2MainDel = uuidv7();
        const mixedMainDel = uuidv7();
        const mixedPreDel = uuidv7();
        const gen1StaleDel = uuidv7();
        const twoGenDel1 = uuidv7();
        const twoGenDel2 = uuidv7();
        cleanups.push(async () => {
          await db.query(
            `DELETE FROM ${delegation} WHERE id = ANY($1::uuid[])`,
            [
              [
                gen2MainDel,
                mixedMainDel,
                mixedPreDel,
                gen1StaleDel,
                twoGenDel1,
                twoGenDel2,
              ],
            ],
          );
        });
        await db.query(
          `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
           VALUES ($1, now(), $7, 'call:gen2-main', 'TASK', 'create_task', 'mainnet', NULL, $8, 'accepted'),
                  ($2, now(), $7, 'call:mixed-main', 'TASK', 'create_task', 'mainnet', NULL, $9, 'accepted'),
                  ($3, now(), $7, 'call:mixed-pre', 'TASK', 'create_task', 'preprod', 1, $9, 'accepted'),
                  ($4, now(), $7, 'call:gen1-stale', 'TASK', 'create_task', 'preprod', 1, $10, 'accepted'),
                  ($5, now(), $7, 'call:twogen-1', 'TASK', 'create_task', 'preprod', 1, $11, 'accepted'),
                  ($6, now(), $7, 'call:twogen-2', 'TASK', 'create_task', 'preprod', 2, $11, 'accepted')`,
          [
            gen2MainDel,
            mixedMainDel,
            mixedPreDel,
            gen1StaleDel,
            twoGenDel1,
            twoGenDel2,
            world.ids.turn,
            gen2MainTask.task.id,
            mixedNetTask.task.id,
            gen1StalePreTask.task.id,
            twoGenPreTask.task.id,
          ],
        );
        pausedWakes.length = 0;
        const cronResGen3 = await runEventsCron();
        expect(cronResGen3.status).toBe(200);
        const gen3Joined = pausedWakes.join("\n");
        expect(gen3Joined).toContain(gen2MainTask.task.id);
        expect(gen3Joined).toContain(mixedNetTask.task.id);
        expect(gen3Joined).not.toContain(gen1StalePreTask.task.id);
        expect(gen3Joined).not.toContain(twoGenPreTask.task.id);

        pausedWakes.length = 0;
        await db.query(
          `UPDATE ${shared("sync_metadata")} SET "cursorId" = '2' WHERE key = 'network-generation:preprod'`,
        );
        const cronResGen2 = await runEventsCron();
        expect(cronResGen2.status).toBe(200);
        const gen2Joined = pausedWakes.join("\n");
        expect(gen2Joined).toContain(twoGenPreTask.task.id);
        expect(gen2Joined).not.toContain(gen1StalePreTask.task.id);
      } finally {
        startSpy.mockRestore();
      }
    } finally {
      for (const fn of cleanups.reverse()) await fn();
    }
  });

  it("isolates a Preprod read failure during the events tick so Mainnet wakes and cursors succeed and the Preprod error is logged", async () => {
    const mainnetTask = await seedTaskWithEvent();
    const preprodTask = await seedTaskWithEvent();
    const mainDel = uuidv7();
    const preDel = uuidv7();

    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, now(), $3, 'call:iso-main', 'TASK', 'create_task', 'mainnet', NULL, $4, 'accepted'),
              ($2, now(), $3, 'call:iso-pre', 'TASK', 'create_task', 'preprod', 1, $5, 'accepted')`,
      [
        mainDel,
        preDel,
        world.ids.turn,
        mainnetTask.task.id,
        preprodTask.task.id,
      ],
    );

    const wakes: string[] = [];
    const startSpy = vi
      .spyOn(sokoBotControlPlane, "startTurn")
      .mockImplementation(async (args) => {
        const input = args as {
          message?: string;
          eventBatch?: Array<{
            status: string;
            eventId: string;
            delegationEventAt?: Date;
            delegationIds?: string[];
          }>;
        };
        wakes.push(String(input.message));
        for (const occ of input.eventBatch ?? []) {
          if (occ.delegationIds?.length) {
            await prisma.sokoBotDelegation.updateMany({
              where: { id: { in: occ.delegationIds } },
              data: {
                lastSeenStatus: occ.status,
                lastSeenEventId: occ.eventId,
                ...(occ.delegationEventAt !== undefined
                  ? { lastSeenEventAt: occ.delegationEventAt }
                  : {}),
              },
            });
          }
        }
        return { turnId: uuidv7(), status: "RUNNING" } as never;
      });

    const execute = Client.prototype.query;
    let faultInjected = false;
    const querySpy = vi
      .spyOn(Client.prototype, "query")
      .mockImplementation(function (this: Client, ...args: unknown[]) {
        if (this === db || this === blocker) {
          return execute.apply(this, args as never);
        }
        const sql =
          typeof args[0] === "string"
            ? args[0]
            : ((args[0] as { text?: string })?.text ?? "");
        if (
          !faultInjected &&
          sql.includes(
            `SET LOCAL lock_timeout = '${PREPROD_WAKE_LOCK_TIMEOUT_MS}ms'`,
          )
        ) {
          faultInjected = true;
          return Promise.reject(
            Object.assign(new Error("simulated preprod schema error"), {
              code: "42501",
            }),
          ) as never;
        }
        return execute.apply(this, args as never);
      });

    const errors = expectCoreLog("error", "A scheduled sync failed", 1);

    try {
      await prisma.lock.deleteMany({
        where: {
          key: { in: ["soko-bot-events-sync", "preprod:soko-bot-events-sync"] },
        },
      });
      const cronApp = new Hono();
      mountSyncEvents(cronApp);
      const drainFrom = async (start: number) => {
        let idx = start;
        while (idx < vi.mocked(waitUntil).mock.calls.length) {
          const batch = vi
            .mocked(waitUntil)
            .mock.calls.slice(idx)
            .map(([p]) => p);
          idx = vi.mocked(waitUntil).mock.calls.length;
          await Promise.all(batch);
        }
      };
      const seenMain = vi.mocked(waitUntil).mock.calls.length;
      const cronRes = await cronApp.request("/soko-bot-events", {
        headers: { authorization: "Bearer test-cron-secret" },
      });
      await drainFrom(seenMain);
      const seenPreprod = vi.mocked(waitUntil).mock.calls.length;
      const preprodRes = await cronApp.request("/preprod/soko-bot-events", {
        headers: { authorization: "Bearer test-cron-secret" },
      });
      await drainFrom(seenPreprod);

      expect(cronRes.status).toBe(200);
      expect(preprodRes.status).toBe(200);
      expect(faultInjected).toBe(true);
      expect(wakes.some((m) => m.includes(mainnetTask.task.id))).toBe(true);
      expect(wakes.some((m) => m.includes(preprodTask.task.id))).toBe(false);

      const mainCursor = await prisma.syncMetadata.findUnique({
        where: { key: SOKO_EVENTS_SYNC_KEY },
      });
      expect(mainCursor).not.toBeNull();
      const updatedMainDel = await prisma.sokoBotDelegation.findUniqueOrThrow({
        where: { id: mainDel },
        select: { lastSeenStatus: true, lastSeenEventId: true },
      });
      expect(updatedMainDel).toEqual({
        lastSeenStatus: TaskStatus.INPUT_REQUIRED,
        lastSeenEventId: mainnetTask.event.id,
      });

      expect(errors).toHaveLength(1);
      expect(errors[0]?.event).toMatchObject({
        operation: "cron_sync",
        sync: {
          lockKey: "preprod:soko-bot-events-sync",
          outcome: "failed",
          lock: "released",
        },
        failure: {
          errorName: expect.stringMatching(/Error$/),
        },
      });
    } finally {
      querySpy.mockRestore();
      startSpy.mockRestore();
      await db.query(`DELETE FROM ${delegation} WHERE id IN ($1, $2)`, [
        mainDel,
        preDel,
      ]);
      await prisma.task.deleteMany({
        where: { id: { in: [mainnetTask.task.id, preprodTask.task.id] } },
      });
    }
  });

  function stubBilledInMemoryRuntime() {
    const runtime = getSokoBotRuntime();
    const sessions = new Map<string, string>();
    const createSpy = vi
      .spyOn(runtime, "createSession")
      .mockImplementation(async (input) => {
        const sessionId = `session_${uuidv7()}`;
        sessions.set(sessionId, input.message);
        return {
          sessionId,
          runtimeVersion: "in-memory",
          acceptedAt: new Date().toISOString(),
        };
      });
    const streamSpy = vi
      .spyOn(runtime, "streamEvents")
      .mockImplementation(async function* (input) {
        const message = sessions.get(input.sessionId);
        if (message === undefined) return;
        const at = new Date().toISOString();
        const events: Array<Omit<RuntimeEvent, "meta">> = [
          { type: "session.started", data: { sessionId: input.sessionId } },
          { type: "turn.started", data: { turnId: `turn_${uuidv7()}` } },
          { type: "message.received", data: { message } },
          {
            type: "step.completed",
            data: {
              modelId: "anthropic/claude-haiku-4.5",
              usage: { inputTokens: 200, outputTokens: 100, costUsd: 0.02 },
            },
          },
          {
            type: "message.completed",
            data: { message: "Nothing to add.", finishReason: "stop" },
          },
          { type: "turn.completed", data: {} },
          { type: "session.waiting", data: {} },
        ];
        for (
          let index = Math.max(0, input.startIndex);
          index < events.length;
          index += 1
        ) {
          yield {
            startIndex: index,
            event: {
              ...events[index]!,
              meta: { id: `evt_${uuidv7()}`, at },
            },
          };
        }
      });
    return () => {
      createSpy.mockRestore();
      streamSpy.mockRestore();
    };
  }

  async function setPreprodControlState(pause: string, generation: string) {
    await db.query(
      `UPDATE ${shared("sync_metadata")} SET "cursorId" = $1 WHERE key = 'network-pause:preprod'`,
      [pause],
    );
    await db.query(
      `UPDATE ${shared("sync_metadata")} SET "cursorId" = $1 WHERE key = 'network-generation:preprod'`,
      [generation],
    );
  }

  async function prepareBotForRealEventTurns() {
    const mainnetDb = createNetworkScope("mainnet").networkDb;
    await prisma.sokoBotTurn.update({
      where: { id: world.ids.turn },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    const topUp = 100_000n * 10_000_000_000n;
    await mainnetDb.transaction.create({
      data: {
        userId: world.ids.user,
        amount: topUp,
        sourceCreditBucket: {
          create: {
            userId: world.ids.user,
            amount: topUp,
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        },
      },
    });
    await prisma.sokoBot.update({
      where: { id: world.ids.bot },
      data: {
        name: "Atlas",
        proactivePaused: false,
        proactiveDailyLimit: 100,
      },
    });
    return {
      countEventTurns: () =>
        prisma.sokoBotTurn.findMany({
          where: { sokoBotId: world.ids.bot, source: "EVENT" },
          select: {
            id: true,
            status: true,
            clientTurnId: true,
            userMessage: true,
          },
        }),
      countDebits: () =>
        mainnetDb.transaction.count({
          where: { userId: world.ids.user, amount: { lt: 0n } },
        }),
      cleanupBotTurns: async () => {
        await mainnetDb.sokoBotSchedule.deleteMany({
          where: { sokoBotId: world.ids.bot },
        });
        await prisma.chatRoom.deleteMany({
          where: { createdByUserId: world.ids.user },
        });
        await db.query(
          `DELETE FROM ${shared("sync_metadata")} WHERE key IN ('soko-taskboard-bots-v2', $1)`,
          [`soko-taskboard-v2:${world.ids.bot}`],
        );
      },
    };
  }

  it("gates taskboard wakes on open Preprod at the matching generation with zero turns or charges otherwise", async () => {
    const restoreRuntime = stubBilledInMemoryRuntime();
    const { countEventTurns, countDebits, cleanupBotTurns } =
      await prepareBotForRealEventTurns();
    await prisma.sokoBot.update({
      where: { id: world.ids.bot },
      data: { followWholeBoard: true },
    });

    const oneHourAgo = new Date(Date.now() - 3_600_000);
    const tenMinAgo = new Date(Date.now() - 600_000);
    const oneMinAgo = new Date(Date.now() - 60_000);
    await prisma.syncMetadata.upsert({
      where: { key: "soko-taskboard-bots-v2" },
      create: {
        key: "soko-taskboard-bots-v2",
        createdAt: oneHourAgo,
        lastSyncedAt: oneHourAgo,
      },
      update: { cursorId: null, createdAt: oneHourAgo },
    });
    await prisma.syncMetadata.upsert({
      where: { key: `soko-taskboard-v2:${world.ids.bot}` },
      create: {
        key: `soko-taskboard-v2:${world.ids.bot}`,
        createdAt: oneHourAgo,
        lastSyncedAt: oneHourAgo,
      },
      update: { cursorId: null, createdAt: oneHourAgo },
    });

    const taskTb = await prisma.task.create({
      data: {
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
        name: "Preprod Taskboard Mention",
        status: TaskStatus.RUNNING,
        visibility: "PUBLIC",
        updatedAt: oneMinAgo,
      },
    });
    const delId = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, $2, $3, 'call:tb-gate', 'TASK', 'create_task', 'preprod', 1, $4, 'accepted')`,
      [delId, tenMinAgo, world.ids.turn, taskTb.id],
    );
    await prisma.sokoBotTaskWatch.create({
      data: {
        sokoBotId: world.ids.bot,
        taskId: taskTb.id,
        lastSeenEventAt: tenMinAgo,
        lastSeenStatus: "RUNNING",
      },
    });
    await prisma.taskEvent.create({
      data: {
        taskId: taskTb.id,
        userId: other.ids.user,
        comment: "@Atlas please check this Preprod board comment",
        createdAt: oneMinAgo,
      },
    });

    const runBoard = async () => {
      await prisma.syncMetadata.updateMany({
        where: {
          key: {
            in: [
              "soko-taskboard-bots-v2",
              `soko-taskboard-v2:${world.ids.bot}`,
            ],
          },
        },
        data: { cursorId: null },
      });
      return new SokoBotTaskboardSyncService().syncTaskboard({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
    };

    try {
      // 1. Paused at generation 1 -> no turn, no charge
      await setPreprodControlState("paused", "1");
      expect((await runBoard()).woken).toBe(0);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);

      // 2. Closed (unreadable control row) -> warn logged once (operation name only), no turn, no charge
      const warns = expectCoreLog(
        "warn",
        "Could not read the Preprod pause and generation",
        1,
      );
      await setPreprodControlState("open", "not-a-count");
      expect((await runBoard()).woken).toBe(0);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);
      expect(warns[0]?.event.operation).toBe("soko_bot_taskboard_sync");
      expect(warns[0]?.event.sokoBot).toBeUndefined();

      // 3. Open at another generation (2 != 1) -> no turn, no charge
      await setPreprodControlState("open", "2");
      expect((await runBoard()).woken).toBe(0);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);

      // 4. Open at matching generation (1 == 1) -> turn starts and charges
      await setPreprodControlState("open", "1");
      expect((await runBoard()).woken).toBe(1);
      const turns = await countEventTurns();
      expect(turns).toHaveLength(1);
      expect(turns[0]?.status).toBe("COMPLETED");
      expect(turns[0]?.userMessage).toContain(taskTb.id);
      expect(turns[0]?.userMessage).toContain(
        "@Atlas please check this Preprod board comment",
      );
      expect(await countDebits()).toBe(1);
    } finally {
      restoreRuntime();
      await db.query(`DELETE FROM ${delegation} WHERE id = $1`, [delId]);
      await prisma.task.deleteMany({ where: { id: taskTb.id } });
      await cleanupBotTurns();
    }
  });

  it("gates proactive attention wakes on open Preprod at the matching generation with zero turns or charges otherwise", async () => {
    const restoreRuntime = stubBilledInMemoryRuntime();
    const { countEventTurns, countDebits, cleanupBotTurns } =
      await prepareBotForRealEventTurns();
    await prisma.sokoBot.update({
      where: { id: world.ids.bot },
      data: { followWholeBoard: false },
    });

    const fourHoursAgo = new Date(Date.now() - 4 * 3_600_000);
    const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000);
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    await prisma.syncMetadata.upsert({
      where: { key: "soko-taskboard-bots-v2" },
      create: {
        key: "soko-taskboard-bots-v2",
        createdAt: fourHoursAgo,
        lastSyncedAt: fourHoursAgo,
      },
      update: { cursorId: null, createdAt: fourHoursAgo },
    });
    await prisma.syncMetadata.upsert({
      where: { key: `soko-taskboard-v2:${world.ids.bot}` },
      create: {
        key: `soko-taskboard-v2:${world.ids.bot}`,
        createdAt: fourHoursAgo,
        lastSyncedAt: fourHoursAgo,
      },
      update: { cursorId: null, createdAt: fourHoursAgo },
    });

    const staleTask = await prisma.task.create({
      data: {
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
        name: "Unhandled Preprod Failure",
        status: TaskStatus.FAILED,
        visibility: "PUBLIC",
        updatedAt: twoHoursAgo,
      },
    });
    const failedEvent = await prisma.taskEvent.create({
      data: {
        taskId: staleTask.id,
        status: TaskStatus.FAILED,
        comment: "Worker exited",
        createdAt: twoHoursAgo,
      },
    });
    // Already seen on the taskboard cursor so only proactive findAttentionItems can wake the bot.
    await prisma.sokoBotTaskWatch.create({
      data: {
        sokoBotId: world.ids.bot,
        taskId: staleTask.id,
        lastSeenEventAt: twoHoursAgo,
        lastSeenEventId: failedEvent.id,
        lastSeenStatus: "FAILED",
      },
    });
    const delId = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "createdAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, $2, $2, $3, 'call:pro-gate', 'TASK', 'create_task', 'preprod', 1, $4, 'accepted')`,
      [delId, threeHoursAgo, world.ids.turn, staleTask.id],
    );

    const runProactiveViaBoard = async () => {
      await prisma.syncMetadata.updateMany({
        where: {
          key: {
            in: [
              "soko-taskboard-bots-v2",
              `soko-taskboard-v2:${world.ids.bot}`,
            ],
          },
        },
        data: { cursorId: null },
      });
      return new SokoBotTaskboardSyncService().syncTaskboard({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
    };

    try {
      // 1. Paused at generation 1 -> no turn, no charge
      await setPreprodControlState("paused", "1");
      expect((await runProactiveViaBoard()).woken).toBe(0);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);

      // 2. Closed (unreadable control row) -> warn logged (operation name only), no turn, no charge
      const warns = expectCoreLog(
        "warn",
        "Could not read the Preprod pause and generation",
        2,
      );
      await setPreprodControlState("open", "not-a-count");
      expect(
        await findAttentionItems({
          id: world.ids.bot,
          userId: world.ids.user,
          projectId: null,
          workspaceId: world.ids.workspace,
          followWholeBoard: false,
          now: new Date(),
          cutoverAt: fourHoursAgo,
        }),
      ).toEqual([]);
      expect((await runProactiveViaBoard()).woken).toBe(0);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);
      expect(warns[0]?.event.operation).toBe("soko_bot_proactive");
      expect(warns[0]?.event.sokoBot).toBeUndefined();

      // 3. Open at another generation (2 != 1) -> no turn, no charge
      await setPreprodControlState("open", "2");
      expect((await runProactiveViaBoard()).woken).toBe(0);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);

      // 4. Open at matching generation (1 == 1) -> proactive attention turn starts and charges
      await setPreprodControlState("open", "1");
      expect((await runProactiveViaBoard()).woken).toBe(1);
      const turns = await countEventTurns();
      expect(turns).toHaveLength(1);
      expect(turns[0]?.status).toBe("COMPLETED");
      expect(turns[0]?.userMessage).toContain(staleTask.id);
      expect(turns[0]?.userMessage).toContain("Needs attention");
      expect(await countDebits()).toBe(1);
    } finally {
      restoreRuntime();
      await db.query(`DELETE FROM ${delegation} WHERE id = $1`, [delId]);
      await prisma.sokoBotNudge.deleteMany({
        where: { sokoBotId: world.ids.bot },
      });
      await prisma.task.deleteMany({ where: { id: staleTask.id } });
      await cleanupBotTurns();
    }
  });

  it("gates follower Task completion summaries through startTaskSummaryTurn on open Preprod at the matching generation", async () => {
    const restoreRuntime = stubBilledInMemoryRuntime();
    const { countEventTurns, countDebits, cleanupBotTurns } =
      await prepareBotForRealEventTurns();

    const t0 = new Date(Date.now() - 5 * 60_000);
    if (t0.getUTCMinutes() % 15 === 0) t0.setUTCMinutes(t0.getUTCMinutes() + 1);
    const summaryTask = await prisma.task.create({
      data: {
        workspaceId: world.ids.workspace,
        ownerId: world.ids.user,
        name: "Preprod Completed Deliverable",
        status: TaskStatus.COMPLETED,
        visibility: "PUBLIC",
      },
    });
    await prisma.taskFollower.create({
      data: {
        taskId: summaryTask.id,
        userId: world.ids.user,
        createdAt: new Date(t0.getTime() - 60_000),
      },
    });
    const delId = uuidv7();
    await db.query(
      `INSERT INTO ${delegation} (id, "updatedAt", "turnId", "toolCallId", kind, action, network, "preprodGeneration", "taskId", outcome)
       VALUES ($1, $2, $3, 'call:sum-gate', 'TASK', 'create_task', 'preprod', 1, $4, 'accepted')`,
      [delId, t0, world.ids.turn, summaryTask.id],
    );
    await prisma.taskEvent.create({
      data: {
        taskId: summaryTask.id,
        status: TaskStatus.COMPLETED,
        sokoBotId: world.ids.bot,
        comment: "Completed Preprod deliverable",
        createdAt: t0,
      },
    });

    const stepClock = (stepHours: number) => {
      const next = new Date(t0.getTime() + stepHours * 65 * 60_000);
      if (next.getUTCMinutes() % 15 === 0) {
        next.setUTCMinutes(next.getUTCMinutes() + 1);
      }
      return next;
    };

    try {
      // 1. Paused at generation 1 -> deferred, no turn, no charge
      await setPreprodControlState("paused", "1");
      const pausedRes = await syncTaskInterest({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
        now: stepClock(0),
      });
      expect(pausedRes.sent).toBe(0);
      expect(pausedRes.deferred).toBeGreaterThanOrEqual(1);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);

      // 2. Closed (unreadable control row) -> warn logged once (operation name only), no turn, no charge
      const warns = expectCoreLog(
        "warn",
        "Could not read the Preprod pause and generation",
        1,
      );
      await setPreprodControlState("open", "not-a-count");
      const closedRes = await syncTaskInterest({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
        now: stepClock(1),
      });
      expect(closedRes.sent).toBe(0);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);
      expect(warns[0]?.event.operation).toBe("task_interest_summary");
      expect(warns[0]?.event.task).toBeUndefined();

      // 3. Open at another generation (2 != 1) -> deferred, no turn, no charge
      await setPreprodControlState("open", "2");
      const staleRes = await syncTaskInterest({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
        now: stepClock(2),
      });
      expect(staleRes.sent).toBe(0);
      expect(await countEventTurns()).toHaveLength(0);
      expect(await countDebits()).toBe(0);

      // 4. Open at matching generation (1 == 1) -> summary turn starts and charges
      await setPreprodControlState("open", "1");
      const openRes = await syncTaskInterest({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
        now: stepClock(3),
      });
      expect(openRes.sent).toBe(1);
      const turns = await countEventTurns();
      expect(turns).toHaveLength(1);
      expect(turns[0]?.status).toBe("COMPLETED");
      expect(turns[0]?.clientTurnId).toMatch(/^task-interest:/);
      expect(await countDebits()).toBe(1);
    } finally {
      restoreRuntime();
      await db.query(`DELETE FROM ${delegation} WHERE id = $1`, [delId]);
      await prisma.task.deleteMany({ where: { id: summaryTask.id } });
      await cleanupBotTurns();
    }
  });
});
