import {
  Channel,
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS, convertCentsToCredits } from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";

import type { CoworkerCapAlertCheck } from "@/helpers/coworker-cap-alerts";
import {
  CHARGEABLE_TASK_STATUSES,
  isRestrictedThirdPartyCoworker,
  requireTaskStatusChargeable,
} from "@/helpers/coworker-credit-safety";
import {
  getCoworkerGrant,
  getCoworkerRollingSpendCents,
  lockCoworkerGrantPolicies,
  lockCoworkerGrantPolicy,
  lockTaskSpendPolicy,
  resolveBillingWorkspaceId,
} from "@/helpers/coworker-grants";
import { conflict, forbidden } from "@/helpers/error";
import { isPrismaUniqueViolation } from "@/helpers/prisma";
import { dispatchTaskNotification } from "@/helpers/task-notifications";
import type { NetworkScope, SharedDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { AuthenticationContext } from "@/middleware/auth";

export { emitCoworkerCapAlertsIfNeeded } from "@/helpers/coworker-cap-alerts";

export const SPEND_APPROVAL_PENDING_TTL_MS = 72 * 60 * 60 * 1_000;
export const SPEND_APPROVAL_APPROVED_TTL_MS = 24 * 60 * 60 * 1_000;

export interface CoworkerSpendGuardContext {
  authContext: AuthenticationContext;
  workspaceId: string;
  taskId: string;
  rail: TaskSpendApprovalRail;
  agentId?: string | null;
  agentName?: string | null;
  approvalId?: string | null;
  idempotencyKey?: string | null;
}

export interface SpendGuardPassResult {
  consumeApprovalId: string | null;
  billingWorkspaceId?: string | null;
  capAlertCheck: CoworkerCapAlertCheck | null;
}

async function parkTaskSpendApprovalCommitted(params: {
  taskId: string;
  coworkerId: string;
  workspaceId: string;
  network: string;
  rail: TaskSpendApprovalRail;
  agentId: string | null;
  agentName: string | null;
  quotedCents: bigint;
  reason: TaskSpendApprovalReason;
  overageCents: bigint | null;
  idempotencyKey: string | null;
  now: Date;
}): Promise<{ approvalId: string; alreadyPending: boolean }> {
  const expiresAt = new Date(
    params.now.getTime() + SPEND_APPROVAL_PENDING_TTL_MS,
  );

  // Expire any stale PENDING approval for this task before checking uniqueness.
  await prisma.taskSpendApproval.updateMany({
    where: {
      taskId: params.taskId,
      status: TaskSpendApprovalStatus.PENDING,
      expiresAt: { lte: params.now },
    },
    data: { status: TaskSpendApprovalStatus.EXPIRED },
  });

  const existingPending = await prisma.taskSpendApproval.findFirst({
    where: {
      taskId: params.taskId,
      status: TaskSpendApprovalStatus.PENDING,
    },
    select: {
      id: true,
      idempotencyKey: true,
      quotedCents: true,
      reason: true,
    },
  });

  if (existingPending) {
    const sameKey =
      params.idempotencyKey !== null &&
      existingPending.idempotencyKey === params.idempotencyKey;
    return {
      approvalId: existingPending.id,
      alreadyPending: !sameKey,
    };
  }

  let approvalId: string;
  try {
    const created = await prisma.$transaction(async (tx) => {
      const approval = await tx.taskSpendApproval.create({
        data: {
          taskId: params.taskId,
          coworkerId: params.coworkerId,
          workspaceId: params.workspaceId,
          network: params.network,
          rail: params.rail,
          agentId: params.agentId,
          agentName: params.agentName,
          quotedCents: params.quotedCents,
          reason: params.reason,
          overageCents: params.overageCents,
          idempotencyKey: params.idempotencyKey,
          status: TaskSpendApprovalStatus.PENDING,
          expiresAt,
        },
        select: { id: true },
      });

      let needsDeferredPark = false;
      const task = await (async () => {
        await tx.$executeRaw`SAVEPOINT sp_park_task_status`;
        await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
        try {
          const updated = await tx.task.update({
            where: { id: params.taskId },
            data: { status: TaskStatus.APPROVAL_REQUIRED },
            select: {
              id: true,
              ownerId: true,
              assigneeUserId: true,
              name: true,
              projectId: true,
              workspaceId: true,
              project: { select: { name: true } },
              assignee: { select: { name: true } },
              assigneeSokoBot: { select: { name: true } },
            },
          });
          await tx.$executeRaw`RELEASE SAVEPOINT sp_park_task_status`;
          return updated;
        } catch {
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT sp_park_task_status`;
          needsDeferredPark = true;
          return await tx.task.findUniqueOrThrow({
            where: { id: params.taskId },
            select: {
              id: true,
              ownerId: true,
              assigneeUserId: true,
              name: true,
              projectId: true,
              workspaceId: true,
              project: { select: { name: true } },
              assignee: { select: { name: true } },
              assigneeSokoBot: { select: { name: true } },
            },
          });
        }
      })();

      const quotedCredits = convertCentsToCredits(params.quotedCents);
      const comment = params.agentName
        ? `Requested approval to spend ${quotedCredits} credits for ${params.agentName}`
        : `Requested approval to spend ${quotedCredits} credits`;

      const event = await tx.taskEvent.create({
        data: {
          taskId: params.taskId,
          status: TaskStatus.APPROVAL_REQUIRED,
          coworkerId: params.coworkerId,
          comment,
          channel: Channel.SOKOSUMI,
        },
        select: { id: true },
      });

      return { approval, task, event, needsDeferredPark };
    });

    approvalId = created.approval.id;

    // Schedule deferred status flip ONLY after the approval transaction commits
    // and only while this specific approval row is still PENDING, so a rolled-back
    // transaction or already-decided approval can never strand the task.
    if (created.needsDeferredPark) {
      waitUntil(
        prisma.task
          .updateMany({
            where: {
              id: params.taskId,
              archivedAt: null,
              status: { in: [...CHARGEABLE_TASK_STATUSES] },
              taskSpendApprovals: {
                some: {
                  id: approvalId,
                  status: TaskSpendApprovalStatus.PENDING,
                },
              },
            },
            data: { status: TaskStatus.APPROVAL_REQUIRED },
          })
          .catch(() => undefined),
      );
    }

    // Best-effort enriched "Needs you" notification for APPROVAL_REQUIRED.
    await dispatchTaskNotification(
      created.task,
      created.event.id,
      TaskStatus.APPROVAL_REQUIRED,
      null,
    );
  } catch (error) {
    if (!isPrismaUniqueViolation(error)) {
      throw error;
    }
    const raced = await prisma.taskSpendApproval.findFirst({
      where: {
        taskId: params.taskId,
        status: TaskSpendApprovalStatus.PENDING,
      },
      select: { id: true, idempotencyKey: true },
    });
    if (!raced) {
      throw error;
    }
    return {
      approvalId: raced.id,
      alreadyPending:
        params.idempotencyKey === null ||
        raced.idempotencyKey !== params.idempotencyKey,
    };
  }

  return { approvalId, alreadyPending: false };
}

/**
 * Emergency kill-switch check: refuses paused, revoked/denied, or expired
 * grants for restricted third-party coworkers, without blocking on spendPolicy.
 * Used before re-issuing a live bearer x402 payment header on VERIFIED replay
 * and on non-billing coworker writes (chat messages/files, Task events).
 */
export async function assertCoworkerGrantNotBlocked(params: {
  authContext: AuthenticationContext;
  workspaceId: string;
  billingWorkspaceId?: string;
  network: NetworkScope["network"];
  tx?: SharedDb;
  now?: Date;
}): Promise<void> {
  if (!isRestrictedThirdPartyCoworker(params.authContext, params.network)) {
    return;
  }
  const now = params.now ?? new Date();
  const db: SharedDb = params.tx ?? prisma;
  const workspaceIds =
    params.billingWorkspaceId &&
    params.billingWorkspaceId !== params.workspaceId
      ? [params.billingWorkspaceId, params.workspaceId]
      : [params.workspaceId];
  for (const workspaceId of workspaceIds) {
    const grant = await getCoworkerGrant(
      {
        coworkerId: params.authContext.coworkerId,
        workspaceId,
      },
      db,
    );
    assertGrantNotBlocked(grant, now);
  }
}

/**
 * Fast fail-closed check that a restricted third-party coworker is not paused,
 * revoked/denied, expired, missing `credits.spend_agents`, or set to
 * `spendPolicy: NONE` in the workspace (and billing workspace if moved).
 * Run before outbound HTTP calls (x402 402 fetches) and before re-signing
 * PENDING x402 payments so blocked coworkers cannot probe or trigger node signs.
 */
export async function assertCoworkerGrantActiveForSpend(params: {
  authContext: AuthenticationContext;
  workspaceId: string;
  billingWorkspaceId?: string;
  network: NetworkScope["network"];
  tx?: SharedDb;
  now?: Date;
}): Promise<void> {
  if (!isRestrictedThirdPartyCoworker(params.authContext, params.network)) {
    return;
  }
  const now = params.now ?? new Date();
  const db: SharedDb = params.tx ?? prisma;
  const authoritativeWorkspaceId =
    params.billingWorkspaceId ?? params.workspaceId;
  const grant = await getCoworkerGrant(
    {
      coworkerId: params.authContext.coworkerId,
      workspaceId: authoritativeWorkspaceId,
    },
    db,
  );
  assertGrantAllowsSpend(grant, now);
  if (authoritativeWorkspaceId !== params.workspaceId) {
    const placementGrant = await getCoworkerGrant(
      {
        coworkerId: params.authContext.coworkerId,
        workspaceId: params.workspaceId,
      },
      db,
    );
    assertGrantNotBlocked(placementGrant, now);
  }
}

/**
 * Pre-sign Spend Guard check for sign-before-debit flows (x402 Jobs).
 * Runs the full policy, cap, and voucher check (parking a PENDING approval when
 * required) BEFORE calling `payment.payX402(...)` so unapproved third-party
 * coworkers can never trigger on-chain signing or burn payment-node quota.
 * Does NOT consume approval vouchers; atomic consumption stays inside `spend()`.
 */
export async function preflightCoworkerSpendGuard(params: {
  guard: CoworkerSpendGuardContext;
  scope: NetworkScope;
  quotedCents: bigint;
  now?: Date;
}): Promise<void> {
  if (
    !isRestrictedThirdPartyCoworker(
      params.guard.authContext,
      params.scope.network,
    )
  ) {
    return;
  }
  await prisma.$transaction(async (tx) => {
    await enforceCoworkerSpendGuard({
      guard: params.guard,
      scope: params.scope,
      quotedCents: params.quotedCents,
      tx,
      now: params.now,
    });
  });
}

function assertGrantNotBlocked(
  grant: Awaited<ReturnType<typeof getCoworkerGrant>>,
  now: Date,
): void {
  if (grant?.pausedAt) {
    throw forbidden("This Coworker is paused in this workspace", {
      kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED,
    });
  }

  if (
    grant &&
    (grant.status === CoworkerGrantStatus.REVOKED ||
      grant.status === CoworkerGrantStatus.DENIED)
  ) {
    throw forbidden("This Coworker grant was revoked or denied", {
      kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED,
    });
  }

  if (grant?.expiresAt && grant.expiresAt <= now) {
    throw forbidden("This Coworker grant has expired", {
      kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED,
    });
  }
}

function assertGrantAllowsSpend(
  grant: Awaited<ReturnType<typeof getCoworkerGrant>>,
  now: Date,
): CoworkerSpendPolicy {
  assertGrantNotBlocked(grant, now);

  if (grant !== null && grant.status !== CoworkerGrantStatus.GRANTED) {
    throw forbidden(
      "This Coworker grant is not active and cannot authorize spending",
      {
        kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED,
      },
    );
  }

  if (grant !== null && !grant.scopes.includes("credits.spend_agents")) {
    throw forbidden(
      "This Coworker grant does not include permission to spend credits on agents",
      {
        kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED,
      },
    );
  }

  const spendPolicy = grant?.spendPolicy ?? CoworkerSpendPolicy.APPROVE_EACH;
  if (spendPolicy === CoworkerSpendPolicy.NONE) {
    throw forbidden(
      "Spending is disabled for this Coworker in this workspace",
      {
        kind: CORE_API_ERROR_KINDS.COWORKER_SPEND_DISABLED,
      },
    );
  }

  return spendPolicy;
}

/**
 * Atomic Spend Guard invoked inside `spend()` under the caller's open
 * `serializableTransaction` BEFORE `recordSpend()`. Enforced on both Mainnet
 * and Preprod for non-grandfathered THIRD_PARTY coworkers.
 */
export async function enforceCoworkerSpendGuard(params: {
  guard: CoworkerSpendGuardContext;
  scope: NetworkScope;
  quotedCents: bigint;
  tx: SharedDb;
  now?: Date;
}): Promise<SpendGuardPassResult> {
  const { guard, scope, quotedCents, tx } = params;
  if (!isRestrictedThirdPartyCoworker(guard.authContext, scope.network)) {
    return { consumeApprovalId: null, capAlertCheck: null };
  }

  const now = params.now ?? new Date();
  const coworkerId = guard.authContext.coworkerId;

  const initialTask = await tx.task.findUnique({
    where: { id: guard.taskId },
    select: {
      id: true,
      ownerId: true,
      organizationId: true,
      workspaceId: true,
      status: true,
      archivedAt: true,
      assigneeId: true,
      maxCents: true,
      autoApproveSpendWithinCap: true,
    },
  });

  // Authorize spend against the billing workspace (which owns the debited
  // credits), even if the Task was moved to another placement workspace.
  const billingWorkspaceId =
    initialTask &&
    (initialTask.organizationId !== undefined ||
      initialTask.ownerId !== undefined)
      ? await resolveBillingWorkspaceId(
          {
            ownerId: initialTask.ownerId ?? null,
            organizationId: initialTask.organizationId ?? null,
            fallbackWorkspaceId: initialTask.workspaceId ?? guard.workspaceId,
          },
          tx,
        )
      : guard.workspaceId;

  const initialPlacementWorkspaceId =
    initialTask?.workspaceId ?? guard.workspaceId;

  // Serialize Spend Guard with concurrent spend bursts AND grant/Task policy
  // mutations (pause, revoke, scope removal, cap reduction, Task move) by
  // locking both billing and placement grant keys in deterministic order, then
  // the Task key, before reading the authoritative grant and Task caps.
  await lockCoworkerGrantPolicies(
    {
      coworkerId,
      workspaceIds: [billingWorkspaceId, initialPlacementWorkspaceId],
    },
    tx,
  );
  await lockTaskSpendPolicy(guard.taskId, tx);

  const task =
    (await tx.task.findUnique({
      where: { id: guard.taskId },
      select: {
        id: true,
        ownerId: true,
        organizationId: true,
        workspaceId: true,
        status: true,
        archivedAt: true,
        assigneeId: true,
        maxCents: true,
        autoApproveSpendWithinCap: true,
      },
    })) ?? initialTask;

  if (task?.archivedAt !== null && task?.archivedAt !== undefined) {
    throw forbidden("Cannot charge credits on an archived Task");
  }
  if (task?.status !== undefined) {
    requireTaskStatusChargeable(task.status);
  }
  if (task?.assigneeId !== undefined && task.assigneeId !== coworkerId) {
    throw forbidden(
      "You can only spend credits on Tasks assigned to your coworker",
    );
  }

  const placementWorkspaceId = task?.workspaceId ?? initialPlacementWorkspaceId;
  if (
    placementWorkspaceId !== billingWorkspaceId &&
    placementWorkspaceId !== initialPlacementWorkspaceId
  ) {
    await lockCoworkerGrantPolicy(
      { coworkerId, workspaceId: placementWorkspaceId },
      tx,
    );
  }

  const grant = await getCoworkerGrant(
    { coworkerId, workspaceId: billingWorkspaceId },
    tx,
  );
  const spendPolicy = assertGrantAllowsSpend(grant, now);

  // If the Task was moved to a different placement workspace, pausing or
  // revoking the coworker in that placement workspace also blocks spend.
  if (placementWorkspaceId !== billingWorkspaceId) {
    const placementGrant = await getCoworkerGrant(
      { coworkerId, workspaceId: placementWorkspaceId },
      tx,
    );
    assertGrantNotBlocked(placementGrant, now);
  }

  // Compute net rolling spend & cap overages BEFORE checking any voucher so
  // an owner-approved APPROVE_EACH voucher can never bypass subsequently
  // exhausted or lowered caps without an admin CAP_EXCEEDED override.
  const rolling = await getCoworkerRollingSpendCents(
    {
      coworkerId,
      workspaceId: billingWorkspaceId,
      taskId: guard.taskId,
      networkScope: scope,
      now,
    },
    tx,
  );

  // Evaluate cap overages across per-charge, Task cap, rolling 24h, and rolling 30d.
  let maxOverageCents = 0n;
  const checkCap = (limit: bigint | null | undefined, projected: bigint) => {
    if (limit === null || limit === undefined) return;
    if (projected > limit) {
      const overage = projected - limit;
      if (overage > maxOverageCents) {
        maxOverageCents = overage;
      }
    }
  };

  if (spendPolicy !== CoworkerSpendPolicy.UNLIMITED) {
    checkCap(grant?.maxPerChargeCents, quotedCents);
    checkCap(grant?.maxDailyCents, rolling.spent24hCents + quotedCents);
    checkCap(grant?.maxMonthlyCents, rolling.spent30dCents + quotedCents);
  }
  // Per-Task cap always applies when set on the Task.
  checkCap(task?.maxCents, rolling.taskSpentCents + quotedCents);
  const hasOverage = maxOverageCents > 0n;

  const capAlertCheck =
    grant && (grant.maxDailyCents !== null || grant.maxMonthlyCents !== null)
      ? {
          coworkerId,
          workspaceId: billingWorkspaceId,
          grantId: grant.id,
          network: scope.network,
          maxDailyCents: grant.maxDailyCents,
          maxMonthlyCents: grant.maxMonthlyCents,
          spent24hAfterCents: rolling.spent24hCents + quotedCents,
          spent30dAfterCents: rolling.spent30dCents + quotedCents,
        }
      : null;

  // Step 2: Validate single-use approval voucher if supplied.
  if (guard.approvalId) {
    const [lockedApproval] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM ${sharedTable("task_spend_approval")}
      WHERE "id" = ${guard.approvalId}::uuid
      FOR UPDATE
    `;
    if (!lockedApproval) {
      throw forbidden("Spend approval voucher not found", {
        kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_INVALID,
      });
    }

    const approval = await tx.taskSpendApproval.findUnique({
      where: { id: guard.approvalId },
    });

    const matchesTarget =
      approval !== null &&
      approval.status === TaskSpendApprovalStatus.APPROVED &&
      approval.expiresAt > now &&
      approval.taskId === guard.taskId &&
      approval.coworkerId === coworkerId &&
      approval.workspaceId === billingWorkspaceId &&
      approval.network === scope.network &&
      approval.rail === guard.rail &&
      (approval.agentId === null ||
        approval.agentId === (guard.agentId ?? null)) &&
      quotedCents <= approval.quotedCents &&
      (!hasOverage ||
        (approval.reason === TaskSpendApprovalReason.CAP_EXCEEDED &&
          (approval.overageCents === null ||
            maxOverageCents <= approval.overageCents)));

    if (!matchesTarget) {
      throw forbidden(
        "Spend approval voucher is invalid, expired, already consumed, or does not cover this charge",
        { kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_INVALID },
      );
    }

    return {
      consumeApprovalId: approval.id,
      billingWorkspaceId,
      capAlertCheck,
    };
  }

  const hasExplicitCap =
    task?.maxCents != null ||
    grant?.maxPerChargeCents != null ||
    grant?.maxDailyCents != null ||
    grant?.maxMonthlyCents != null;
  const requiresApproveEach =
    spendPolicy === CoworkerSpendPolicy.APPROVE_EACH &&
    !(
      task?.autoApproveSpendWithinCap === true &&
      hasExplicitCap &&
      !hasOverage
    );

  if (requiresApproveEach || hasOverage) {
    const reason = hasOverage
      ? TaskSpendApprovalReason.CAP_EXCEEDED
      : TaskSpendApprovalReason.APPROVE_EACH;
    const overageCents = hasOverage ? maxOverageCents : null;

    const parked = await parkTaskSpendApprovalCommitted({
      taskId: guard.taskId,
      coworkerId,
      workspaceId: billingWorkspaceId,
      network: scope.network,
      rail: guard.rail,
      agentId: guard.agentId ?? null,
      agentName: guard.agentName ?? null,
      quotedCents,
      reason,
      overageCents,
      idempotencyKey: guard.idempotencyKey ?? null,
      now,
    });

    if (parked.alreadyPending) {
      throw forbidden(
        "Another spend approval is already pending on this Task",
        {
          kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_PENDING,
          extensions: {
            approvalId: parked.approvalId,
            taskId: guard.taskId,
          },
        },
      );
    }

    throw forbidden(
      "Human spend approval is required before charging credits",
      {
        kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_REQUIRED,
        extensions: {
          approvalId: parked.approvalId,
          taskId: guard.taskId,
          quotedCredits: convertCentsToCredits(quotedCents),
          reason: reason.toLowerCase(),
          ...(overageCents !== null
            ? { overageCredits: convertCentsToCredits(overageCents) }
            : {}),
        },
      },
    );
  }

  return {
    consumeApprovalId: null,
    billingWorkspaceId,
    capAlertCheck,
  };
}

/**
 * Atomically marks a validated approval voucher as CONSUMED inside the same
 * transaction that writes the debit Transaction row.
 */
export async function consumeTaskSpendApproval(
  tx: SharedDb,
  approvalId: string,
  transactionId: string,
  consumedAt: Date,
): Promise<void> {
  const updated = await tx.taskSpendApproval.updateMany({
    where: {
      id: approvalId,
      status: TaskSpendApprovalStatus.APPROVED,
    },
    data: {
      status: TaskSpendApprovalStatus.CONSUMED,
      consumedAt,
      consumedTransactionId: transactionId,
    },
  });
  if (updated.count !== 1) {
    throw conflict("Spend approval voucher was already consumed or modified");
  }
}
