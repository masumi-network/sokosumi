import { TaskStatus } from "@sokosumi/database";
import { ssrfSafeFetch } from "@sokosumi/net";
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
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import {
  SOKO_EVENTS_SYNC_KEY,
  SokoBotEventsSyncService,
} from "@/services/soko-bot-events-sync.service";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import {
  decisionSellerResponse,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import { delegation, link, net, shared } from "@/test-fixtures/delegation-job";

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
    world = await seedDecisionJob(db);
    await prisma.user.update({
      where: { id: world.ids.user },
      data: { preprodEnabled: true },
    });
    await db.query(
      `DELETE FROM ${shared("sync_metadata")} WHERE key LIKE '%soko-events-v2%' OR key IN ('network-pause:preprod', 'network-generation:preprod')`,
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
    await other?.cleanup();
    await blocker?.end();
    await db?.end();
    await prisma.$disconnect();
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
        await new SokoBotEventsSyncService().syncDelegatedWork({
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
      const syncDuringLock = new SokoBotEventsSyncService().syncDelegatedWork({
        abortSignal: new AbortController().signal,
        shouldContinue: () => true,
      });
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
      await new SokoBotEventsSyncService().syncDelegatedWork({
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
      await new SokoBotEventsSyncService().syncDelegatedWork({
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
        await new SokoBotEventsSyncService().syncDelegatedWork({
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
        await new SokoBotEventsSyncService().syncDelegatedWork({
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
        if (!injected && sql.includes("SET LOCAL lock_timeout = '250ms'")) {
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
      await new SokoBotEventsSyncService().syncDelegatedWork({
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
});
