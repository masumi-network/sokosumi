import { setTimeout as sleep } from "node:timers/promises";

import {
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
  VendorTrustTier,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { Client, type Pool } from "pg";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const pools = vi.hoisted(() => [] as Pool[]);

vi.mock("@vercel/functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/functions")>();
  return {
    ...actual,
    attachDatabasePool: (pool: Pool) => {
      pools.push(pool);
      actual.attachDatabasePool(pool);
    },
  };
});
vi.unmock("@/lib/db/prisma");
vi.mock("@/helpers/task-notifications", () => ({
  dispatchTaskNotification: vi.fn(async () => undefined),
}));

import {
  pauseCoworkerGrant,
  revokeCoworkerGrant,
  upsertCoworkerGrant,
} from "@/helpers/coworker-grants";
import {
  consumeTaskSpendApproval,
  enforceCoworkerSpendGuard,
  preflightCoworkerSpendGuard,
} from "@/helpers/coworker-spend-guard";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { AuthenticationContext } from "@/middleware/auth";

const ON_POSTGRES =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitForBlockedWaiter(
  observer: Client,
  blockerPid: number,
  timeoutMs = 5_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await observer.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`,
      [blockerPid],
    );
    const waiter = rows[0]?.pid;
    if (waiter !== undefined) {
      return waiter;
    }
    await sleep(20);
  }
  throw new Error(
    `Timed out waiting for a PostgreSQL backend to block on pid ${blockerPid}`,
  );
}

async function backendPid(tx: {
  $queryRaw: <T = unknown>(query: TemplateStringsArray) => Promise<T>;
}): Promise<number> {
  const [row] = await tx.$queryRaw<
    { pid: number }[]
  >`SELECT pg_backend_pid() AS pid`;
  if (!row) {
    throw new Error("Could not determine PostgreSQL backend pid");
  }
  return row.pid;
}

async function catchHttpError(promise: Promise<unknown>): Promise<{
  status: number;
  kind?: string;
  message: string;
}> {
  try {
    await promise;
    throw new Error("Expected HTTPException to be thrown");
  } catch (error) {
    expect(error).toBeInstanceOf(HTTPException);
    const httpErr = error as HTTPException;
    const cause = httpErr.cause as { kind?: string } | undefined;
    return {
      status: httpErr.status,
      kind: cause?.kind,
      message: httpErr.message,
    };
  }
}

interface SeededFixture {
  userId: string;
  vendorId: string;
  coworkerId: string;
  billingWorkspaceId: string;
  placementOrgId: string;
  placementWorkspaceId: string;
  taskId: string;
  movedTaskId: string;
  authContext: AuthenticationContext;
}

describe.runIf(ON_POSTGRES)(
  "Coworker Spend Guard concurrency and advisory lock serialization (PostgreSQL)",
  () => {
    let observer: Client;
    const createdFixtures: SeededFixture[] = [];

    beforeAll(async () => {
      observer = new Client({ connectionString: process.env.DATABASE_URL });
      await observer.connect();
    });

    afterEach(async () => {
      while (createdFixtures.length > 0) {
        const fx = createdFixtures.pop();
        if (!fx) continue;
        await prisma.taskSpendApproval.deleteMany({
          where: { taskId: { in: [fx.taskId, fx.movedTaskId] } },
        });
        await prisma.taskEvent.deleteMany({
          where: { taskId: { in: [fx.taskId, fx.movedTaskId] } },
        });
        await prisma.task.deleteMany({
          where: { id: { in: [fx.taskId, fx.movedTaskId] } },
        });
        await prisma.coworkerGrant.deleteMany({
          where: { coworkerId: fx.coworkerId },
        });
        await prisma.coworker.deleteMany({ where: { id: fx.coworkerId } });
        await prisma.vendor.deleteMany({ where: { id: fx.vendorId } });
        await prisma.workspace.deleteMany({
          where: {
            id: { in: [fx.billingWorkspaceId, fx.placementWorkspaceId] },
          },
        });
        await prisma.organization.deleteMany({
          where: { id: fx.placementOrgId },
        });
        await prisma.user.deleteMany({ where: { id: fx.userId } });
      }
    });

    afterAll(async () => {
      await observer?.end();
      await Promise.all(pools.map((pool) => pool.end()));
    });

    async function seedFixture(): Promise<SeededFixture> {
      const suffix = uuidv7();
      const userId = uuidv7();
      const vendorId = uuidv7();
      const coworkerId = uuidv7();
      const billingWorkspaceId = uuidv7();
      const placementOrgId = uuidv7();
      const placementWorkspaceId = uuidv7();
      const taskId = uuidv7();
      const movedTaskId = uuidv7();

      const now = new Date();
      await prisma.user.create({
        data: {
          id: userId,
          name: "Race Owner",
          email: `spend-guard-race-${suffix}@example.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
      });
      await prisma.workspace.create({
        data: {
          id: billingWorkspaceId,
          userId,
          organizationId: null,
        },
      });
      await prisma.organization.create({
        data: {
          id: placementOrgId,
          name: `Placement Org ${suffix}`,
          slug: `placement-org-${suffix}`,
          createdAt: now,
        },
      });
      await prisma.workspace.create({
        data: {
          id: placementWorkspaceId,
          userId: null,
          organizationId: placementOrgId,
        },
      });
      await prisma.vendor.create({
        data: {
          id: vendorId,
          name: `Third Party Vendor ${suffix}`,
          slug: `tp-vendor-${suffix}`,
          trustTier: VendorTrustTier.THIRD_PARTY,
        },
      });
      await prisma.coworker.create({
        data: {
          id: coworkerId,
          name: "Third Party Coworker",
          slug: `tp-coworker-${suffix}`,
          vendorId,
          isWhitelisted: false,
          legacyUnrestricted: false,
        },
      });
      await prisma.coworkerGrant.createMany({
        data: [
          {
            coworkerId,
            workspaceId: billingWorkspaceId,
            status: CoworkerGrantStatus.GRANTED,
            scopes: ["tasks.collaborate", "credits.spend_agents"],
            spendPolicy: CoworkerSpendPolicy.CAPPED,
            maxDailyCents: 1_000n,
            maxMonthlyCents: 10_000n,
            resolvedById: userId,
          },
          {
            coworkerId,
            workspaceId: placementWorkspaceId,
            status: CoworkerGrantStatus.GRANTED,
            scopes: ["tasks.collaborate", "credits.spend_agents"],
            spendPolicy: CoworkerSpendPolicy.CAPPED,
            maxDailyCents: 1_000n,
            maxMonthlyCents: 10_000n,
            resolvedById: userId,
          },
        ],
      });
      await prisma.task.createMany({
        data: [
          {
            id: taskId,
            name: "Standard Task",
            ownerId: userId,
            organizationId: null,
            workspaceId: billingWorkspaceId,
            assigneeId: coworkerId,
            status: TaskStatus.RUNNING,
          },
          {
            id: movedTaskId,
            name: "Moved Task",
            ownerId: userId,
            organizationId: null,
            workspaceId: placementWorkspaceId,
            assigneeId: coworkerId,
            status: TaskStatus.RUNNING,
          },
        ],
      });

      const fx: SeededFixture = {
        userId,
        vendorId,
        coworkerId,
        billingWorkspaceId,
        placementOrgId,
        placementWorkspaceId,
        taskId,
        movedTaskId,
        authContext: {
          actor: "coworker",
          coworkerId,
          vendorId,
          trustTier: VendorTrustTier.THIRD_PARTY,
          legacyUnrestricted: false,
          requestNetwork: "mainnet",
        },
      };
      createdFixtures.push(fx);
      return fx;
    }

    it("serializes Spend Guard before a racing pauseCoworkerGrant (Ordering A: guard commits first)", async () => {
      const fx = await seedFixture();
      const scope = createNetworkScope("mainnet");
      const guardHeld = createDeferred<number>();
      const releaseGuard = createDeferred();

      const guardTx = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        const result = await enforceCoworkerSpendGuard({
          guard: {
            authContext: fx.authContext,
            workspaceId: fx.billingWorkspaceId,
            taskId: fx.taskId,
            rail: TaskSpendApprovalRail.X402_JOB,
          },
          scope,
          quotedCents: 200n,
          tx,
        });
        guardHeld.resolve(pid);
        await releaseGuard.promise;
        return result;
      });
      guardTx.catch((error) => guardHeld.reject(error));

      const guardPid = await guardHeld.promise;

      // Start pause while Spend Guard holds the advisory lock.
      const pausePromise = pauseCoworkerGrant({
        coworkerId: fx.coworkerId,
        workspaceId: fx.billingWorkspaceId,
        actorUserId: fx.userId,
      });

      await waitForBlockedWaiter(observer, guardPid);
      releaseGuard.resolve();

      const [guardResult, pausedGrant] = await Promise.all([
        guardTx,
        pausePromise,
      ]);

      expect(guardResult.billingWorkspaceId).toBe(fx.billingWorkspaceId);
      expect(pausedGrant.pausedAt).not.toBeNull();

      // Any subsequent spend now sees the committed pause.
      const afterPause = await catchHttpError(
        prisma.$transaction((tx) =>
          enforceCoworkerSpendGuard({
            guard: {
              authContext: fx.authContext,
              workspaceId: fx.billingWorkspaceId,
              taskId: fx.taskId,
              rail: TaskSpendApprovalRail.X402_JOB,
            },
            scope,
            quotedCents: 200n,
            tx,
          }),
        ),
      );
      expect(afterPause.status).toBe(403);
      expect(afterPause.kind).toBe(CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED);
    });

    it("blocks a racing Spend Guard until pauseCoworkerGrant commits and then rejects spend (Ordering B: pause first)", async () => {
      const fx = await seedFixture();
      const scope = createNetworkScope("mainnet");
      const pauseHeld = createDeferred<number>();
      const releasePause = createDeferred();

      const pauseTx = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        const grant = await pauseCoworkerGrant(
          {
            coworkerId: fx.coworkerId,
            workspaceId: fx.billingWorkspaceId,
            actorUserId: fx.userId,
          },
          tx,
        );
        pauseHeld.resolve(pid);
        await releasePause.promise;
        return grant;
      });
      pauseTx.catch((error) => pauseHeld.reject(error));

      const pausePid = await pauseHeld.promise;

      const guardPromise = prisma.$transaction((tx) =>
        enforceCoworkerSpendGuard({
          guard: {
            authContext: fx.authContext,
            workspaceId: fx.billingWorkspaceId,
            taskId: fx.taskId,
            rail: TaskSpendApprovalRail.X402_JOB,
          },
          scope,
          quotedCents: 200n,
          tx,
        }),
      );

      await waitForBlockedWaiter(observer, pausePid);
      releasePause.resolve();

      const [pausedGrant, guardErr] = await Promise.all([
        pauseTx,
        catchHttpError(guardPromise),
      ]);

      expect(pausedGrant.pausedAt).not.toBeNull();
      expect(guardErr.status).toBe(403);
      expect(guardErr.kind).toBe(CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED);
    });

    it("serializes Spend Guard with concurrent cap reduction and scope removal via upsertCoworkerGrant", async () => {
      const fx = await seedFixture();
      const scope = createNetworkScope("mainnet");

      // 1. Concurrent cap reduction from 1000n to 100n blocks a 200n spend.
      const capHeld = createDeferred<number>();
      const releaseCap = createDeferred();

      const lowerCapTx = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        const grant = await upsertCoworkerGrant(
          {
            coworkerId: fx.coworkerId,
            workspaceId: fx.billingWorkspaceId,
            actorUserId: fx.userId,
            status: CoworkerGrantStatus.GRANTED,
            scopes: ["tasks.collaborate", "credits.spend_agents"],
            spendPolicy: CoworkerSpendPolicy.CAPPED,
            maxDailyCents: 100n,
          },
          tx,
        );
        capHeld.resolve(pid);
        await releaseCap.promise;
        return grant;
      });
      lowerCapTx.catch((error) => capHeld.reject(error));

      const capPid = await capHeld.promise;

      const capRaceSpend = prisma.$transaction((tx) =>
        enforceCoworkerSpendGuard({
          guard: {
            authContext: fx.authContext,
            workspaceId: fx.billingWorkspaceId,
            taskId: fx.taskId,
            rail: TaskSpendApprovalRail.X402_JOB,
          },
          scope,
          quotedCents: 200n,
          tx,
        }),
      );

      await waitForBlockedWaiter(observer, capPid);
      releaseCap.resolve();

      const [updatedGrant, capErr] = await Promise.all([
        lowerCapTx,
        catchHttpError(capRaceSpend),
      ]);

      expect(updatedGrant.maxDailyCents).toBe(100n);
      expect(capErr.status).toBe(403);
      expect(capErr.kind).toBe(CORE_API_ERROR_KINDS.SPEND_APPROVAL_REQUIRED);

      // 2. Concurrent removal of `credits.spend_agents` blocks spend immediately.
      // Use a fresh fixture so step 1's deferred APPROVAL_REQUIRED parking on
      // `fx.taskId` cannot race with step 2's chargeable-status check.
      const scopeFx = await seedFixture();
      const scopeHeld = createDeferred<number>();
      const releaseScope = createDeferred();

      const dropScopeTx = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        const grant = await upsertCoworkerGrant(
          {
            coworkerId: scopeFx.coworkerId,
            workspaceId: scopeFx.billingWorkspaceId,
            actorUserId: scopeFx.userId,
            status: CoworkerGrantStatus.GRANTED,
            scopes: ["tasks.collaborate"],
            spendPolicy: CoworkerSpendPolicy.CAPPED,
            maxDailyCents: 1_000n,
          },
          tx,
        );
        scopeHeld.resolve(pid);
        await releaseScope.promise;
        return grant;
      });
      dropScopeTx.catch((error) => scopeHeld.reject(error));

      const scopePid = await scopeHeld.promise;

      const scopeRaceSpend = prisma.$transaction((tx) =>
        enforceCoworkerSpendGuard({
          guard: {
            authContext: scopeFx.authContext,
            workspaceId: scopeFx.billingWorkspaceId,
            taskId: scopeFx.taskId,
            rail: TaskSpendApprovalRail.X402_JOB,
          },
          scope,
          quotedCents: 50n,
          tx,
        }),
      );

      await waitForBlockedWaiter(observer, scopePid);
      releaseScope.resolve();

      const [scopedGrant, scopeErr] = await Promise.all([
        dropScopeTx,
        catchHttpError(scopeRaceSpend),
      ]);

      expect(scopedGrant.scopes).toEqual(["tasks.collaborate"]);
      expect(scopeErr.status).toBe(403);
      expect(scopeErr.kind).toBe(CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED);
    });

    it("blocks a racing Spend Guard until revokeCoworkerGrant commits and then rejects spend", async () => {
      const fx = await seedFixture();
      const scope = createNetworkScope("mainnet");
      const revokeHeld = createDeferred<number>();
      const releaseRevoke = createDeferred();

      const revokeTx = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        const grant = await revokeCoworkerGrant(
          {
            coworkerId: fx.coworkerId,
            workspaceId: fx.billingWorkspaceId,
            actorUserId: fx.userId,
          },
          tx,
        );
        revokeHeld.resolve(pid);
        await releaseRevoke.promise;
        return grant;
      });
      revokeTx.catch((error) => revokeHeld.reject(error));

      const revokePid = await revokeHeld.promise;

      const guardPromise = prisma.$transaction((tx) =>
        enforceCoworkerSpendGuard({
          guard: {
            authContext: fx.authContext,
            workspaceId: fx.billingWorkspaceId,
            taskId: fx.taskId,
            rail: TaskSpendApprovalRail.X402_JOB,
          },
          scope,
          quotedCents: 200n,
          tx,
        }),
      );

      await waitForBlockedWaiter(observer, revokePid);
      releaseRevoke.resolve();

      const [revokedGrant, guardErr] = await Promise.all([
        revokeTx,
        catchHttpError(guardPromise),
      ]);

      expect(revokedGrant.status).toBe(CoworkerGrantStatus.REVOKED);
      expect(guardErr.status).toBe(403);
      expect(guardErr.kind).toBe(CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED);
    });

    it("serializes moved-Task Spend Guard against placement-workspace pause via deterministic multi-workspace locks", async () => {
      const fx = await seedFixture();
      const scope = createNetworkScope("mainnet");
      const placementPauseHeld = createDeferred<number>();
      const releasePlacementPause = createDeferred();

      // Pause coworker in the placement workspace (NOT the billing workspace).
      const pauseTx = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        const grant = await pauseCoworkerGrant(
          {
            coworkerId: fx.coworkerId,
            workspaceId: fx.placementWorkspaceId,
            actorUserId: fx.userId,
          },
          tx,
        );
        placementPauseHeld.resolve(pid);
        await releasePlacementPause.promise;
        return grant;
      });
      pauseTx.catch((error) => placementPauseHeld.reject(error));

      const pausePid = await placementPauseHeld.promise;

      const movedSpend = prisma.$transaction((tx) =>
        enforceCoworkerSpendGuard({
          guard: {
            authContext: fx.authContext,
            workspaceId: fx.placementWorkspaceId,
            taskId: fx.movedTaskId,
            rail: TaskSpendApprovalRail.X402_JOB,
          },
          scope,
          quotedCents: 200n,
          tx,
        }),
      );

      await waitForBlockedWaiter(observer, pausePid);
      releasePlacementPause.resolve();

      const [pausedPlacement, spendErr] = await Promise.all([
        pauseTx,
        catchHttpError(movedSpend),
      ]);

      expect(pausedPlacement.pausedAt).not.toBeNull();
      expect(spendErr.status).toBe(403);
      expect(spendErr.kind).toBe(CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED);
    });

    it("prevents concurrent approve/deny overwrite and double-consumption on TaskSpendApproval", async () => {
      const fx = await seedFixture();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 60 * 60 * 1_000);

      // 1. Concurrent approve vs deny on PENDING approval: only one transitions.
      const pendingApproval = await prisma.taskSpendApproval.create({
        data: {
          taskId: fx.taskId,
          coworkerId: fx.coworkerId,
          workspaceId: fx.billingWorkspaceId,
          network: "mainnet",
          rail: TaskSpendApprovalRail.X402_JOB,
          quotedCents: 200n,
          reason: TaskSpendApprovalReason.APPROVE_EACH,
          status: TaskSpendApprovalStatus.PENDING,
          expiresAt,
        },
      });

      const denyHeld = createDeferred<number>();
      const releaseDeny = createDeferred();

      const denyTx = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        await tx.$queryRaw`
          SELECT "id"
          FROM ${sharedTable("task_spend_approval")}
          WHERE "id" = ${pendingApproval.id}::uuid
          FOR UPDATE
        `;
        const updated = await tx.taskSpendApproval.updateMany({
          where: {
            id: pendingApproval.id,
            status: TaskSpendApprovalStatus.PENDING,
          },
          data: { status: TaskSpendApprovalStatus.DENIED },
        });
        denyHeld.resolve(pid);
        await releaseDeny.promise;
        return updated.count;
      });
      denyTx.catch((error) => denyHeld.reject(error));

      const denyPid = await denyHeld.promise;

      const approveTx = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id"
          FROM ${sharedTable("task_spend_approval")}
          WHERE "id" = ${pendingApproval.id}::uuid
          FOR UPDATE
        `;
        const updated = await tx.taskSpendApproval.updateMany({
          where: {
            id: pendingApproval.id,
            status: TaskSpendApprovalStatus.PENDING,
          },
          data: {
            status: TaskSpendApprovalStatus.APPROVED,
            approvedAt: now,
            approvedById: fx.userId,
          },
        });
        return updated.count;
      });

      await waitForBlockedWaiter(observer, denyPid);
      releaseDeny.resolve();

      const [denyCount, approveCount] = await Promise.all([denyTx, approveTx]);
      expect(denyCount).toBe(1);
      expect(approveCount).toBe(0);

      const finalDecision = await prisma.taskSpendApproval.findUniqueOrThrow({
        where: { id: pendingApproval.id },
      });
      expect(finalDecision.status).toBe(TaskSpendApprovalStatus.DENIED);

      // 2. Concurrent voucher redemption: consumeTaskSpendApproval succeeds once.
      const approvedVoucher = await prisma.taskSpendApproval.create({
        data: {
          taskId: fx.taskId,
          coworkerId: fx.coworkerId,
          workspaceId: fx.billingWorkspaceId,
          network: "mainnet",
          rail: TaskSpendApprovalRail.X402_JOB,
          quotedCents: 200n,
          reason: TaskSpendApprovalReason.APPROVE_EACH,
          status: TaskSpendApprovalStatus.APPROVED,
          approvedAt: now,
          approvedById: fx.userId,
          expiresAt,
        },
      });

      const consumeHeld = createDeferred<number>();
      const releaseConsume = createDeferred();

      const firstConsume = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        await consumeTaskSpendApproval(tx, approvedVoucher.id, uuidv7(), now);
        consumeHeld.resolve(pid);
        await releaseConsume.promise;
        return "consumed";
      });
      firstConsume.catch((error) => consumeHeld.reject(error));

      const consumePid = await consumeHeld.promise;

      const secondConsume = prisma.$transaction(async (tx) => {
        await consumeTaskSpendApproval(tx, approvedVoucher.id, uuidv7(), now);
        return "consumed";
      });

      await waitForBlockedWaiter(observer, consumePid);
      releaseConsume.resolve();

      const [firstOutcome, secondErr] = await Promise.all([
        firstConsume,
        catchHttpError(secondConsume),
      ]);

      expect(firstOutcome).toBe("consumed");
      expect(secondErr.status).toBe(409);

      const consumedRow = await prisma.taskSpendApproval.findUniqueOrThrow({
        where: { id: approvedVoucher.id },
      });
      expect(consumedRow.status).toBe(TaskSpendApprovalStatus.CONSUMED);
    });

    it("serializes preflightCoworkerSpendGuard without deadlocking when a Task moves into a workspace whose grant is being paused", async () => {
      const fx = await seedFixture();
      const scope = createNetworkScope("mainnet");

      // Create a destination org workspace where the coworker is paused while
      // holding its grant policy advisory lock.
      const destOrg = await prisma.organization.create({
        data: {
          id: uuidv7(),
          name: "Dest Move Org",
          slug: `dest-move-${uuidv7()}`,
        },
      });
      const destWorkspace = await prisma.workspace.create({
        data: {
          id: uuidv7(),
          organizationId: destOrg.id,
        },
      });
      await upsertCoworkerGrant({
        coworkerId: fx.coworkerId,
        workspaceId: destWorkspace.id,
        actorUserId: fx.userId,
        status: CoworkerGrantStatus.GRANTED,
        scopes: ["tasks.collaborate", "credits.spend_agents"],
        spendPolicy: CoworkerSpendPolicy.CAPPED,
        maxDailyCents: 1_000n,
      });

      // Move task to destWorkspace so billingWorkspaceId !== placementWorkspaceId.
      await prisma.task.update({
        where: { id: fx.taskId },
        data: { workspaceId: destWorkspace.id },
      });

      const pauseHeld = createDeferred<number>();
      const releasePause = createDeferred();

      const pauseDestTx = prisma.$transaction(async (tx) => {
        const pid = await backendPid(tx);
        await pauseCoworkerGrant(
          {
            coworkerId: fx.coworkerId,
            workspaceId: destWorkspace.id,
            actorUserId: fx.userId,
          },
          tx,
        );
        pauseHeld.resolve(pid);
        await releasePause.promise;
      });
      pauseDestTx.catch((error) => pauseHeld.reject(error));

      const pausePid = await pauseHeld.promise;

      const preflightPromise = preflightCoworkerSpendGuard({
        guard: {
          authContext: fx.authContext,
          workspaceId: fx.billingWorkspaceId,
          taskId: fx.taskId,
          rail: TaskSpendApprovalRail.X402_JOB,
        },
        scope,
        quotedCents: 100n,
      });

      await waitForBlockedWaiter(observer, pausePid);
      releasePause.resolve();

      const [, preflightErr] = await Promise.all([
        pauseDestTx,
        catchHttpError(preflightPromise),
      ]);

      expect(preflightErr.status).toBe(403);
      expect(preflightErr.kind).toBe(
        CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED,
      );
    });
  },
);
