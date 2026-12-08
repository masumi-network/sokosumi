import {
  Channel,
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  MemberRole,
  NotificationKind,
  type Prisma,
  TaskSpendApprovalRail,
  TaskSpendApprovalReason,
  TaskSpendApprovalStatus,
  TaskStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS, convertCentsToCredits } from "@sokosumi/utils";

import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import {
  getCoworkerGrant,
  getCoworkerRollingSpendCents,
} from "@/helpers/coworker-grants";
import { forbidden } from "@/helpers/error";
import { createNotification } from "@/helpers/notifications";
import { isPrismaUniqueViolation } from "@/helpers/prisma";
import { dispatchTaskNotification } from "@/helpers/task-notifications";
import type { NetworkScope, SharedDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { AuthenticationContext } from "@/middleware/auth";

export const SPEND_APPROVAL_PENDING_TTL_MS = 72 * 60 * 60 * 1_000;
export const SPEND_APPROVAL_APPROVED_TTL_MS = 24 * 60 * 60 * 1_000;

const CAP_ALERT_WARNING_PERCENT = 80n;
const CAP_ALERT_EXHAUSTED_PERCENT = 100n;
const ROLLING_24H_MS = 24 * 60 * 60 * 1_000;
const ROLLING_30D_MS = 30 * 24 * 60 * 60 * 1_000;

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
  capAlertCheck: {
    coworkerId: string;
    workspaceId: string;
    grantId: string;
    maxDailyCents: bigint | null;
    maxMonthlyCents: bigint | null;
    spent24hAfterCents: bigint;
    spent30dAfterCents: bigint;
  } | null;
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
          // If an outer transaction (e.g. x402-job Step 10) holds FOR SHARE on
          // task, defer the status flip until right after the outer tx aborts.
          setImmediate(() => {
            void prisma.task
              .update({
                where: { id: params.taskId },
                data: { status: TaskStatus.APPROVAL_REQUIRED },
              })
              .catch(() => undefined);
          });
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

      return { approval, task, event };
    });

    approvalId = created.approval.id;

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
 * Used before re-issuing a live bearer x402 payment header on VERIFIED replay.
 */
export async function assertCoworkerGrantNotBlocked(params: {
  authContext: AuthenticationContext;
  workspaceId: string;
  network: NetworkScope["network"];
  tx?: SharedDb;
  now?: Date;
}): Promise<void> {
  if (!isRestrictedThirdPartyCoworker(params.authContext, params.network)) {
    return;
  }
  const now = params.now ?? new Date();
  const grant = await getCoworkerGrant(
    {
      coworkerId: params.authContext.coworkerId,
      workspaceId: params.workspaceId,
    },
    (params.tx ?? prisma) as unknown as Prisma.TransactionClient,
  );
  assertGrantNotBlocked(grant, now);
}

/**
 * Fast fail-closed check that a restricted third-party coworker is not paused,
 * revoked/denied, expired, or set to `spendPolicy: NONE` in the workspace.
 * Run before outbound HTTP calls (x402 402 fetches) and before re-signing
 * PENDING x402 payments so blocked coworkers cannot probe or trigger node signs.
 */
export async function assertCoworkerGrantActiveForSpend(params: {
  authContext: AuthenticationContext;
  workspaceId: string;
  network: NetworkScope["network"];
  tx?: SharedDb;
  now?: Date;
}): Promise<void> {
  if (!isRestrictedThirdPartyCoworker(params.authContext, params.network)) {
    return;
  }
  const now = params.now ?? new Date();
  const grant = await getCoworkerGrant(
    {
      coworkerId: params.authContext.coworkerId,
      workspaceId: params.workspaceId,
    },
    (params.tx ?? prisma) as unknown as Prisma.TransactionClient,
  );
  assertGrantAllowsSpend(grant, now);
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

  // Serialize concurrent spend bursts for the same (coworkerId, workspaceId) and Task
  // using transaction-scoped advisory locks rather than row FOR UPDATE locks so an
  // out-of-band `parkTaskSpendApprovalCommitted` write never self-deadlocks on `task`.
  const grantLockKey = `coworker_spend_guard:${coworkerId}:${guard.workspaceId}`;
  const taskLockKey = `coworker_spend_guard_task:${guard.taskId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${grantLockKey}::TEXT, 0))`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${taskLockKey}::TEXT, 0))`;

  const [grant, task] = await Promise.all([
    getCoworkerGrant(
      { coworkerId, workspaceId: guard.workspaceId },
      tx as unknown as Prisma.TransactionClient,
    ),
    tx.task.findUnique({
      where: { id: guard.taskId },
      select: {
        id: true,
        maxCents: true,
        autoApproveSpendWithinCap: true,
      },
    }),
  ]);

  const spendPolicy = assertGrantAllowsSpend(grant, now);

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
      approval.workspaceId === guard.workspaceId &&
      approval.network === scope.network &&
      approval.rail === guard.rail &&
      (approval.agentId === null ||
        approval.agentId === (guard.agentId ?? null)) &&
      quotedCents <= approval.quotedCents;

    if (!matchesTarget) {
      throw forbidden(
        "Spend approval voucher is invalid, expired, already consumed, or does not cover this charge",
        { kind: CORE_API_ERROR_KINDS.SPEND_APPROVAL_INVALID },
      );
    }

    return { consumeApprovalId: approval.id, capAlertCheck: null };
  }

  // Step 3: Compute net rolling spend (Project + Pool combined, net of refunds).
  const rolling = await getCoworkerRollingSpendCents(
    {
      coworkerId,
      workspaceId: guard.workspaceId,
      taskId: guard.taskId,
      networkScope: scope,
      now,
    },
    tx as unknown as Prisma.TransactionClient,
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
      workspaceId: guard.workspaceId,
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
    capAlertCheck:
      grant && (grant.maxDailyCents !== null || grant.maxMonthlyCents !== null)
        ? {
            coworkerId,
            workspaceId: guard.workspaceId,
            grantId: grant.id,
            maxDailyCents: grant.maxDailyCents,
            maxMonthlyCents: grant.maxMonthlyCents,
            spent24hAfterCents: rolling.spent24hCents + quotedCents,
            spent30dAfterCents: rolling.spent30dCents + quotedCents,
          }
        : null,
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
  await tx.taskSpendApproval.update({
    where: { id: approvalId },
    data: {
      status: TaskSpendApprovalStatus.CONSUMED,
      consumedAt,
      consumedTransactionId: transactionId,
    },
  });
}

/**
 * Best-effort post-commit 80% / 100% cap alert notifications (deduplicated once
 * per rolling window) delivered to Personal owner or Org OWNER/ADMINs.
 */
export async function emitCoworkerCapAlertsIfNeeded(
  check: NonNullable<SpendGuardPassResult["capAlertCheck"]>,
): Promise<void> {
  try {
    const thresholds: Array<{
      window: "24h" | "30d";
      bucket: string;
      percent: 80 | 100;
      spentCents: bigint;
      limitCents: bigint;
    }> = [];

    const nowMs = Date.now();
    const dayBucket = Math.floor(nowMs / ROLLING_24H_MS);
    const monthBucket = Math.floor(nowMs / ROLLING_30D_MS);

    if (check.maxDailyCents && check.maxDailyCents > 0n) {
      const pct = (check.spent24hAfterCents * 100n) / check.maxDailyCents;
      if (pct >= CAP_ALERT_EXHAUSTED_PERCENT) {
        thresholds.push({
          window: "24h",
          bucket: `24h:${dayBucket}:100`,
          percent: 100,
          spentCents: check.spent24hAfterCents,
          limitCents: check.maxDailyCents,
        });
      } else if (pct >= CAP_ALERT_WARNING_PERCENT) {
        thresholds.push({
          window: "24h",
          bucket: `24h:${dayBucket}:80`,
          percent: 80,
          spentCents: check.spent24hAfterCents,
          limitCents: check.maxDailyCents,
        });
      }
    }

    if (check.maxMonthlyCents && check.maxMonthlyCents > 0n) {
      const pct = (check.spent30dAfterCents * 100n) / check.maxMonthlyCents;
      if (pct >= CAP_ALERT_EXHAUSTED_PERCENT) {
        thresholds.push({
          window: "30d",
          bucket: `30d:${monthBucket}:100`,
          percent: 100,
          spentCents: check.spent30dAfterCents,
          limitCents: check.maxMonthlyCents,
        });
      } else if (pct >= CAP_ALERT_WARNING_PERCENT) {
        thresholds.push({
          window: "30d",
          bucket: `30d:${monthBucket}:80`,
          percent: 80,
          spentCents: check.spent30dAfterCents,
          limitCents: check.maxMonthlyCents,
        });
      }
    }

    if (thresholds.length === 0) return;

    const [workspace, coworker] = await Promise.all([
      prisma.workspace.findUnique({
        where: { id: check.workspaceId },
        select: { userId: true, organizationId: true },
      }),
      prisma.coworker.findUnique({
        where: { id: check.coworkerId },
        select: { name: true },
      }),
    ]);
    if (!workspace) return;

    const recipientUserIds: string[] = [];
    if (workspace.organizationId) {
      const admins = await prisma.member.findMany({
        where: {
          organizationId: workspace.organizationId,
          role: { in: [MemberRole.OWNER, MemberRole.ADMIN] },
        },
        select: { userId: true },
      });
      for (const admin of admins) recipientUserIds.push(admin.userId);
    } else if (workspace.userId) {
      recipientUserIds.push(workspace.userId);
    }

    for (const alert of thresholds) {
      for (const userId of recipientUserIds) {
        await createNotification({
          userId,
          kind: NotificationKind.SYSTEM,
          referenceId: check.grantId,
          eventId: `${check.grantId}:${alert.bucket}`,
          messageKey:
            alert.percent === 100
              ? "Notifications.Billing.coworkerCapReached"
              : "Notifications.Billing.coworkerCapWarning",
          messageParams: {
            coworkerName: coworker?.name ?? "Coworker",
            window: alert.window,
            percent: alert.percent,
            spentCredits: convertCentsToCredits(alert.spentCents),
            limitCredits: convertCentsToCredits(alert.limitCents),
          },
          metadata: {
            coworkerId: check.coworkerId,
            grantId: check.grantId,
            workspaceId: check.workspaceId,
          },
        });
      }
    }
  } catch {
    // Cap alerts are best-effort and must never fail a committed debit.
  }
}
