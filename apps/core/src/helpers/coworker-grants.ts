import {
  CoworkerGrantStatus,
  CoworkerSpendPolicy,
  type Prisma,
  type SharedDb,
  TaskScheduleState,
  TaskSpendApprovalStatus,
  TaskStatus,
  ThirdPartyCoworkerTaskPolicy,
  VendorTrustTier,
} from "@sokosumi/database";
import { netTable } from "@sokosumi/database/sql-tables";
import {
  CORE_API_ERROR_KINDS,
  convertCentsToCredits,
  convertCreditsToCents,
} from "@sokosumi/utils";

import { isLegacyUnrestrictedCoworker } from "@/helpers/coworker-credit-safety";
import { lockCoworkerGrantPolicy } from "@/helpers/coworker-grant-workspace";
import { forbidden, notFound, unprocessableEntity } from "@/helpers/error";
import type { NetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import {
  COWORKER_GRANT_SCOPES,
  type CoworkerGrantScope,
} from "@/schemas/coworker-grant.schema";

const DEFAULT_SUGGESTED_TASK_CAP_CREDITS = 10;
const SUGGESTED_CAP_UPLIFT_NUMERATOR = 5n;
const SUGGESTED_CAP_UPLIFT_DENOMINATOR = 4n;
const SUGGESTED_CAP_LOOKBACK_DAYS = 90;
const ROLLING_24H_MS = 24 * 60 * 60 * 1000;
const ROLLING_30D_MS = 30 * 24 * 60 * 60 * 1000;

const HALF_CREDIT_CENTS = convertCreditsToCents(0.5);
const ONE_CREDIT_CENTS = convertCreditsToCents(1);
const FIVE_CREDITS_CENTS = convertCreditsToCents(5);
const TEN_CREDITS_CENTS = convertCreditsToCents(10);
const TWENTY_CREDITS_CENTS = convertCreditsToCents(20);
const HUNDRED_CREDITS_CENTS = convertCreditsToCents(100);

/**
 * Rounds a positive cent amount up to a clean user-friendly credit step:
 * - up to 5 cr: nearest 0.5 cr
 * - up to 20 cr: nearest 1 cr
 * - up to 100 cr: nearest 5 cr
 * - above 100 cr: nearest 10 cr
 */
export function ceilCentsToCleanStep(cents: bigint): bigint {
  if (cents <= 0n) {
    return convertCreditsToCents(DEFAULT_SUGGESTED_TASK_CAP_CREDITS);
  }
  const step =
    cents <= FIVE_CREDITS_CENTS
      ? HALF_CREDIT_CENTS
      : cents <= TWENTY_CREDITS_CENTS
        ? ONE_CREDIT_CENTS
        : cents <= HUNDRED_CREDITS_CENTS
          ? FIVE_CREDITS_CENTS
          : TEN_CREDITS_CENTS;
  return ((cents + step - 1n) / step) * step;
}

export function normalizeCoworkerGrantScopes(
  scopes: readonly string[],
): CoworkerGrantScope[] {
  const allowed = new Set<string>(COWORKER_GRANT_SCOPES);
  const unique = new Set<CoworkerGrantScope>();
  for (const scope of scopes) {
    if (allowed.has(scope)) {
      unique.add(scope as CoworkerGrantScope);
    }
  }
  return [...unique];
}

export function optionalCreditsToCents(
  credits: number | null | undefined,
): bigint | null | undefined {
  if (credits === undefined) return undefined;
  if (credits === null) return null;
  return convertCreditsToCents(credits);
}

export function optionalCentsToCredits(cents: bigint | null): number | null {
  if (cents === null) return null;
  return convertCentsToCredits(cents);
}

export function isCoworkerGrantActive(
  grant: {
    status: CoworkerGrantStatus;
    pausedAt: Date | null;
    expiresAt: Date | null;
  } | null,
  now: Date = new Date(),
): boolean {
  if (!grant) return false;
  if (grant.status !== CoworkerGrantStatus.GRANTED) return false;
  if (grant.pausedAt !== null) return false;
  if (grant.expiresAt !== null && grant.expiresAt <= now) return false;
  return true;
}

export function grantHasScope(
  grant: {
    status: CoworkerGrantStatus;
    pausedAt: Date | null;
    expiresAt: Date | null;
    scopes: string[];
  } | null,
  scope: CoworkerGrantScope,
  now: Date = new Date(),
): boolean {
  if (!isCoworkerGrantActive(grant, now)) return false;
  return grant?.scopes.includes(scope) ?? false;
}

export async function getCoworkerGrant(
  params: { coworkerId: string; workspaceId: string },
  tx: SharedDb = prisma,
) {
  return await tx.coworkerGrant.findUnique({
    where: {
      coworkerId_workspaceId: {
        coworkerId: params.coworkerId,
        workspaceId: params.workspaceId,
      },
    },
  });
}

export {
  boundTaskCapForActor,
  isWorkspaceAdminForWorkspace,
  isWorkspaceMemberForWorkspace,
  lockCoworkerGrantPolicies,
  lockCoworkerGrantPolicy,
  lockTaskSpendPolicy,
  resolveBillingWorkspaceId,
  tryLockCoworkerGrantPolicy,
} from "@/helpers/coworker-grant-workspace";

function withGrantPolicyTx<T>(
  tx: Prisma.TransactionClient,
  work: (innerTx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (Object.is(tx, prisma)) {
    return prisma.$transaction((innerTx) => work(innerTx));
  }
  return work(tx);
}

/**
 * Computes net spend in cents (spends minus refunds, floored at 0) for a
 * coworker in a workspace across rolling 24h, rolling 30d, and optionally one Task.
 */
export async function getCoworkerRollingSpendCents(
  params: {
    coworkerId: string;
    workspaceId: string;
    taskId?: string | null;
    networkScope: NetworkScope;
    now?: Date;
  },
  tx: SharedDb = prisma,
): Promise<{
  spent24hCents: bigint;
  spent30dCents: bigint;
  taskSpentCents: bigint;
}> {
  const now = params.now ?? new Date();
  const since24h = new Date(now.getTime() - ROLLING_24H_MS);
  const since30d = new Date(now.getTime() - ROLLING_30D_MS);
  const network = params.networkScope.network;
  const txTable = netTable(network, "Transaction");
  const bucketTable = netTable(network, "credit_bucket");
  const jobTable = netTable(network, "Job");
  const claimTable = netTable(network, "task_payment_claim");
  const x402Table = netTable(network, "task_x402_payment");

  // Attribute refund rows (amount > 0) to the originating debit's timestamp so
  // a delayed refund of an older charge never creates negative 24h/30d net
  // spend and inflates the current rolling cap.
  const [windowRow] = await tx.$queryRaw<
    Array<{ spent24h: bigint; spent30d: bigint }>
  >`
    SELECT
      COALESCE(
        SUM(-t."amount") FILTER (
          WHERE (
            CASE
              WHEN t."amount" > 0 THEN COALESCE(orig_tx."createdAt", t."createdAt")
              ELSE t."createdAt"
            END
          ) >= ${since24h}
        ),
        0
      )::bigint AS "spent24h",
      COALESCE(
        SUM(-t."amount") FILTER (
          WHERE (
            CASE
              WHEN t."amount" > 0 THEN COALESCE(orig_tx."createdAt", t."createdAt")
              ELSE t."createdAt"
            END
          ) >= ${since30d}
        ),
        0
      )::bigint AS "spent30d"
    FROM ${txTable} t
    LEFT JOIN ${bucketTable} topup
      ON t."amount" > 0
      AND topup."sourceTransactionId" = t."id"
      AND topup."referenceType" = 'REFUND'
    LEFT JOIN ${bucketTable} linkedrefund
      ON topup."id" IS NOT NULL
      AND POSITION('#' IN topup."referenceId") > 0
      AND linkedrefund."referenceType" = 'REFUND'
      AND linkedrefund."referenceId" = SPLIT_PART(topup."referenceId", '#', 1)
    LEFT JOIN ${jobTable} rj
      ON t."amount" > 0
      AND rj."refundedTransactionId" = COALESCE(linkedrefund."sourceTransactionId", t."id")
    LEFT JOIN ${claimTable} rpc
      ON t."amount" > 0
      AND rpc."refundTransactionId" = COALESCE(linkedrefund."sourceTransactionId", t."id")
    LEFT JOIN ${x402Table} rx
      ON t."amount" > 0
      AND rx."refundTransactionId" = COALESCE(linkedrefund."sourceTransactionId", t."id")
    LEFT JOIN ${txTable} orig_tx
      ON orig_tx."id" = COALESCE(rj."transactionId", rpc."transactionId", rx."transactionId")
    WHERE t."coworkerId" = ${params.coworkerId}
      AND t."workspaceId" = ${params.workspaceId}::uuid
      AND t."createdAt" >= ${since30d}
  `;

  let taskSpentCents = 0n;
  if (params.taskId) {
    const [taskRow] = await tx.$queryRaw<Array<{ spentTask: bigint }>>`
      SELECT COALESCE(SUM(-"amount"), 0)::bigint AS "spentTask"
      FROM ${txTable}
      WHERE "taskId" = ${params.taskId}
    `;
    taskSpentCents = taskRow?.spentTask ?? 0n;
  }

  return {
    spent24hCents:
      (windowRow?.spent24h ?? 0n) > 0n ? (windowRow?.spent24h ?? 0n) : 0n,
    spent30dCents:
      (windowRow?.spent30d ?? 0n) > 0n ? (windowRow?.spent30d ?? 0n) : 0n,
    taskSpentCents: taskSpentCents > 0n ? taskSpentCents : 0n,
  };
}

/**
 * Computes a smart suggested Task credit cap for (coworkerId, workspaceId):
 *   ceilToCleanStep(max(highest recent task total or single charge in THIS workspace) * 1.25)
 * Falls back to grant.defaultTaskMaxCents, else 10 credits.
 *
 * Strictly scoped to this workspace's own history so a third-party vendor
 * cannot inflate its own suggested cap globally.
 */
export async function computeSuggestedTaskCapCents(
  params: {
    coworkerId: string;
    workspaceId: string;
    defaultTaskMaxCents?: bigint | null;
    networkScope: NetworkScope;
    now?: Date;
  },
  tx: Prisma.TransactionClient = prisma,
): Promise<bigint> {
  const now = params.now ?? new Date();
  const since = new Date(
    now.getTime() - SUGGESTED_CAP_LOOKBACK_DAYS * ROLLING_24H_MS,
  );
  const txTable = netTable(params.networkScope.network, "Transaction");

  const [row] = await tx.$queryRaw<Array<{ maxCharge: bigint | null }>>`
    WITH per_task AS (
      SELECT
        COALESCE("taskId", "id") AS bucket_key,
        SUM(-"amount")::bigint AS net_spent
      FROM ${txTable}
      WHERE "coworkerId" = ${params.coworkerId}
        AND "workspaceId" = ${params.workspaceId}::uuid
        AND "createdAt" >= ${since}
      GROUP BY COALESCE("taskId", "id")
    )
    SELECT MAX(net_spent)::bigint AS "maxCharge"
    FROM per_task
    WHERE net_spent > 0
  `;

  const highestCents = row?.maxCharge ?? null;
  if (highestCents !== null && highestCents > 0n) {
    const uplifted =
      (highestCents * SUGGESTED_CAP_UPLIFT_NUMERATOR +
        SUGGESTED_CAP_UPLIFT_DENOMINATOR -
        1n) /
      SUGGESTED_CAP_UPLIFT_DENOMINATOR;
    return ceilCentsToCleanStep(uplifted);
  }

  if (
    params.defaultTaskMaxCents !== undefined &&
    params.defaultTaskMaxCents !== null &&
    params.defaultTaskMaxCents > 0n
  ) {
    return params.defaultTaskMaxCents;
  }

  return convertCreditsToCents(DEFAULT_SUGGESTED_TASK_CAP_CREDITS);
}

export async function upsertCoworkerGrant(
  params: {
    coworkerId: string;
    workspaceId: string;
    actorUserId: string;
    status: CoworkerGrantStatus;
    scopes: readonly CoworkerGrantScope[];
    spendPolicy: CoworkerSpendPolicy;
    maxPerChargeCents?: bigint | null;
    maxDailyCents?: bigint | null;
    maxMonthlyCents?: bigint | null;
    defaultTaskMaxCents?: bigint | null;
    expiresAt?: Date | null;
  },
  tx: Prisma.TransactionClient = prisma,
) {
  return await withGrantPolicyTx(tx, async (innerTx) => {
    await lockCoworkerGrantPolicy(
      { coworkerId: params.coworkerId, workspaceId: params.workspaceId },
      innerTx,
    );
    const coworker = await innerTx.coworker.findFirst({
      where: { id: params.coworkerId, archivedAt: null },
      select: {
        id: true,
        vendor: { select: { trustTier: true } },
      },
    });
    if (!coworker) {
      throw notFound("Coworker not found");
    }

    const normalizedScopes = normalizeCoworkerGrantScopes(params.scopes);
    if (
      normalizedScopes.includes("credits.charge_usage") &&
      coworker.vendor.trustTier === VendorTrustTier.THIRD_PARTY
    ) {
      throw unprocessableEntity(
        "Scope credits.charge_usage is restricted to FIRST_PARTY and VERIFIED vendors",
        { kind: CORE_API_ERROR_KINDS.COWORKER_BILLING_NOT_ALLOWED },
      );
    }

    const now = new Date();
    return await innerTx.coworkerGrant.upsert({
      where: {
        coworkerId_workspaceId: {
          coworkerId: params.coworkerId,
          workspaceId: params.workspaceId,
        },
      },
      create: {
        coworkerId: params.coworkerId,
        workspaceId: params.workspaceId,
        status: params.status,
        pausedAt: null,
        scopes: normalizedScopes,
        spendPolicy: params.spendPolicy,
        maxPerChargeCents: params.maxPerChargeCents ?? null,
        maxDailyCents: params.maxDailyCents ?? null,
        maxMonthlyCents: params.maxMonthlyCents ?? null,
        defaultTaskMaxCents: params.defaultTaskMaxCents ?? null,
        expiresAt: params.expiresAt ?? null,
        resolvedAt: now,
        resolvedById: params.actorUserId,
      },
      update: {
        status: params.status,
        scopes: normalizedScopes,
        spendPolicy: params.spendPolicy,
        ...(params.maxPerChargeCents !== undefined && {
          maxPerChargeCents: params.maxPerChargeCents,
        }),
        ...(params.maxDailyCents !== undefined && {
          maxDailyCents: params.maxDailyCents,
        }),
        ...(params.maxMonthlyCents !== undefined && {
          maxMonthlyCents: params.maxMonthlyCents,
        }),
        ...(params.defaultTaskMaxCents !== undefined && {
          defaultTaskMaxCents: params.defaultTaskMaxCents,
        }),
        ...(params.expiresAt !== undefined && {
          expiresAt: params.expiresAt,
        }),
        resolvedAt: now,
        resolvedById: params.actorUserId,
      },
      include: coworkerGrantInclude,
    });
  });
}

/**
 * Pause kill switch: freezes pending spend approvals (rejected while pausedAt != null),
 * pauses ACTIVE schedules for this coworker in the workspace, and blocks new debits/events/chat.
 */
export async function pauseCoworkerGrant(
  params: { coworkerId: string; workspaceId: string; actorUserId: string },
  tx: Prisma.TransactionClient = prisma,
) {
  return await withGrantPolicyTx(tx, async (innerTx) => {
    await lockCoworkerGrantPolicy(
      { coworkerId: params.coworkerId, workspaceId: params.workspaceId },
      innerTx,
    );
    const existing = await innerTx.coworkerGrant.findUnique({
      where: {
        coworkerId_workspaceId: {
          coworkerId: params.coworkerId,
          workspaceId: params.workspaceId,
        },
      },
    });
    const now = new Date();
    const grant = existing
      ? await innerTx.coworkerGrant.update({
          where: { id: existing.id },
          data: { pausedAt: now },
          include: coworkerGrantInclude,
        })
      : await innerTx.coworkerGrant.create({
          data: {
            coworkerId: params.coworkerId,
            workspaceId: params.workspaceId,
            status: CoworkerGrantStatus.GRANTED,
            pausedAt: now,
            scopes: ["tasks.collaborate", "credits.spend_agents"],
            spendPolicy: CoworkerSpendPolicy.APPROVE_EACH,
            resolvedAt: now,
            resolvedById: params.actorUserId,
          },
          include: coworkerGrantInclude,
        });

    await innerTx.taskSchedule.updateMany({
      where: {
        workspaceId: params.workspaceId,
        assigneeId: params.coworkerId,
        state: TaskScheduleState.ACTIVE,
      },
      data: {
        state: TaskScheduleState.PAUSED,
        nextRunAt: null,
      },
    });

    return grant;
  });
}

export async function resumeCoworkerGrant(
  params: { coworkerId: string; workspaceId: string },
  tx: Prisma.TransactionClient = prisma,
) {
  return await withGrantPolicyTx(tx, async (innerTx) => {
    await lockCoworkerGrantPolicy(
      { coworkerId: params.coworkerId, workspaceId: params.workspaceId },
      innerTx,
    );
    const existing = await innerTx.coworkerGrant.findUnique({
      where: {
        coworkerId_workspaceId: {
          coworkerId: params.coworkerId,
          workspaceId: params.workspaceId,
        },
      },
    });
    if (!existing) {
      throw notFound("Coworker grant not found");
    }
    if (existing.status !== CoworkerGrantStatus.GRANTED) {
      throw unprocessableEntity(
        "Only a GRANTED coworker grant can be resumed",
        {
          kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED,
        },
      );
    }
    return await innerTx.coworkerGrant.update({
      where: { id: existing.id },
      data: { pausedAt: null },
      include: coworkerGrantInclude,
    });
  });
}

/**
 * Revoke kill switch: sets REVOKED, cancels pending/approved spend vouchers,
 * cancels GRANT_PENDING tasks, ends ACTIVE/PAUSED schedules, and detaches
 * workspace chat rooms while preserving message history.
 */
export async function revokeCoworkerGrant(
  params: { coworkerId: string; workspaceId: string; actorUserId: string },
  tx: Prisma.TransactionClient = prisma,
) {
  return await withGrantPolicyTx(tx, async (innerTx) => {
    await lockCoworkerGrantPolicy(
      { coworkerId: params.coworkerId, workspaceId: params.workspaceId },
      innerTx,
    );
    const now = new Date();
    const grant = await innerTx.coworkerGrant.upsert({
      where: {
        coworkerId_workspaceId: {
          coworkerId: params.coworkerId,
          workspaceId: params.workspaceId,
        },
      },
      create: {
        coworkerId: params.coworkerId,
        workspaceId: params.workspaceId,
        status: CoworkerGrantStatus.REVOKED,
        pausedAt: null,
        scopes: [],
        spendPolicy: CoworkerSpendPolicy.NONE,
        resolvedAt: now,
        resolvedById: params.actorUserId,
      },
      update: {
        status: CoworkerGrantStatus.REVOKED,
        pausedAt: null,
        resolvedAt: now,
        resolvedById: params.actorUserId,
      },
      include: coworkerGrantInclude,
    });

    const affectedApprovals = await innerTx.taskSpendApproval.findMany({
      where: {
        workspaceId: params.workspaceId,
        coworkerId: params.coworkerId,
        status: TaskSpendApprovalStatus.PENDING,
      },
      select: { taskId: true },
    });
    const affectedTaskIds = [
      ...new Set(affectedApprovals.map((row) => row.taskId)),
    ];

    await innerTx.taskSpendApproval.updateMany({
      where: {
        workspaceId: params.workspaceId,
        coworkerId: params.coworkerId,
        status: {
          in: [
            TaskSpendApprovalStatus.PENDING,
            TaskSpendApprovalStatus.APPROVED,
          ],
        },
      },
      data: { status: TaskSpendApprovalStatus.CANCELED },
    });

    if (affectedTaskIds.length > 0) {
      await innerTx.task.updateMany({
        where: {
          id: { in: affectedTaskIds },
          status: TaskStatus.APPROVAL_REQUIRED,
          taskSpendApprovals: {
            none: {
              status: TaskSpendApprovalStatus.PENDING,
              expiresAt: { gt: now },
            },
          },
        },
        data: { status: TaskStatus.READY },
      });
    }

    await innerTx.task.updateMany({
      where: {
        workspaceId: params.workspaceId,
        assigneeId: params.coworkerId,
        status: TaskStatus.GRANT_PENDING,
      },
      data: { status: TaskStatus.CANCELED },
    });

    await innerTx.taskSchedule.updateMany({
      where: {
        workspaceId: params.workspaceId,
        assigneeId: params.coworkerId,
        state: {
          in: [TaskScheduleState.ACTIVE, TaskScheduleState.PAUSED],
        },
      },
      data: {
        state: TaskScheduleState.ENDED,
        nextRunAt: null,
      },
    });

    // Detach coworker from workspace chat rooms while preserving ChatRoomMessage history.
    const workspace = await innerTx.workspace.findUnique({
      where: { id: params.workspaceId },
      select: { organizationId: true, userId: true },
    });
    if (workspace) {
      const roomWhere: Prisma.ChatRoomWhereInput | null =
        workspace.organizationId
          ? { organizationId: workspace.organizationId }
          : workspace.userId
            ? {
                organizationId: null,
                userMembers: { some: { userId: workspace.userId } },
              }
            : null;
      if (roomWhere) {
        await innerTx.chatRoomCoworkerMember.deleteMany({
          where: {
            coworkerId: params.coworkerId,
            room: { is: roomWhere },
          },
        });
      }
    }

    return grant;
  });
}

/**
 * Enforces Workspace Third-Party Task-Add Policy and CoworkerGrant status
 * whenever a Coworker is assigned to a Task (create, PATCH reassign, or workspace move).
 */
export async function assertWorkspaceThirdPartyTaskAddAllowed(
  params: {
    workspaceId: string;
    coworkerId: string;
    actorKind: "user" | "coworker" | "soko_bot";
    network?: Network;
  },
  tx: Prisma.TransactionClient = prisma,
): Promise<{
  isThirdPartyRestricted: boolean;
  grant: Awaited<ReturnType<typeof getCoworkerGrant>>;
}> {
  const coworker = await tx.coworker.findFirst({
    where: { id: params.coworkerId, archivedAt: null },
    select: {
      id: true,
      legacyUnrestricted: true,
      vendor: { select: { trustTier: true } },
    },
  });

  if (!coworker) {
    return { isThirdPartyRestricted: false, grant: null };
  }

  const isThirdPartyRestricted =
    coworker.vendor.trustTier === VendorTrustTier.THIRD_PARTY &&
    !isLegacyUnrestrictedCoworker(coworker, params.network);

  if (!isThirdPartyRestricted) {
    return { isThirdPartyRestricted: false, grant: null };
  }

  const [workspace, grant] = await Promise.all([
    tx.workspace.findUnique({
      where: { id: params.workspaceId },
      select: { thirdPartyCoworkerTaskPolicy: true },
    }),
    getCoworkerGrant(
      { coworkerId: params.coworkerId, workspaceId: params.workspaceId },
      tx,
    ),
  ]);

  const policy =
    workspace?.thirdPartyCoworkerTaskPolicy ??
    ThirdPartyCoworkerTaskPolicy.APPROVE_EACH_TASK;

  if (policy === ThirdPartyCoworkerTaskPolicy.BLOCK_THIRD_PARTY) {
    throw forbidden(
      "This workspace blocks third-party Coworkers from being assigned to Tasks",
      { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_COWORKER_BLOCKED },
    );
  }

  if (grant?.pausedAt) {
    throw forbidden("This Coworker is paused in this workspace", {
      kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_PAUSED,
    });
  }

  if (
    grant &&
    (grant.status === CoworkerGrantStatus.DENIED ||
      grant.status === CoworkerGrantStatus.REVOKED)
  ) {
    throw forbidden("This Coworker grant was revoked or denied", {
      kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED,
    });
  }

  if (grant?.expiresAt && grant.expiresAt <= new Date()) {
    throw forbidden("This Coworker grant has expired", {
      kind: CORE_API_ERROR_KINDS.COWORKER_GRANT_REVOKED,
    });
  }

  const isGranted = isCoworkerGrantActive(grant);

  // Non-human actors (Soko Bot, coworkers, automated/x402 callers) may never
  // assign a third-party Coworker without an active CoworkerGrant.
  if (params.actorKind !== "user" && !isGranted) {
    throw forbidden(
      "Only a human workspace member can assign a third-party Coworker without an active Coworker grant",
      { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_COWORKER_BLOCKED },
    );
  }

  if (policy === ThirdPartyCoworkerTaskPolicy.GRANTED_COWORKERS && !isGranted) {
    throw forbidden(
      "This workspace requires a pre-approved Coworker grant before assigning a third-party Coworker",
      { kind: CORE_API_ERROR_KINDS.THIRD_PARTY_COWORKER_BLOCKED },
    );
  }

  return { isThirdPartyRestricted: true, grant };
}

export const coworkerGrantInclude = {
  coworker: {
    select: {
      id: true,
      slug: true,
      name: true,
      image: true,
      vendorId: true,
      legacyUnrestricted: true,
      vendor: {
        select: {
          name: true,
          trustTier: true,
        },
      },
    },
  },
} satisfies Prisma.CoworkerGrantInclude;

export type CoworkerGrantWithCoworker = Prisma.CoworkerGrantGetPayload<{
  include: typeof coworkerGrantInclude;
}>;

export function mapCoworkerGrantToDto(
  grant: CoworkerGrantWithCoworker,
  metrics: {
    spent24hCents: bigint;
    spent30dCents: bigint;
    suggestedTaskMaxCents: bigint;
  },
) {
  return {
    id: grant.id,
    createdAt: grant.createdAt,
    updatedAt: grant.updatedAt,
    coworkerId: grant.coworkerId,
    workspaceId: grant.workspaceId,
    status: grant.status,
    pausedAt: grant.pausedAt,
    scopes: normalizeCoworkerGrantScopes(grant.scopes),
    spendPolicy: grant.spendPolicy,
    maxPerChargeCredits: optionalCentsToCredits(grant.maxPerChargeCents),
    maxDailyCredits: optionalCentsToCredits(grant.maxDailyCents),
    maxMonthlyCredits: optionalCentsToCredits(grant.maxMonthlyCents),
    defaultTaskMaxCredits: optionalCentsToCredits(grant.defaultTaskMaxCents),
    expiresAt: grant.expiresAt,
    resolvedAt: grant.resolvedAt,
    spent24hCredits: convertCentsToCredits(metrics.spent24hCents),
    spent30dCredits: convertCentsToCredits(metrics.spent30dCents),
    suggestedTaskMaxCredits: convertCentsToCredits(
      metrics.suggestedTaskMaxCents,
    ),
    coworker: {
      id: grant.coworker.id,
      slug: grant.coworker.slug,
      name: grant.coworker.name,
      image: grant.coworker.image,
      vendorId: grant.coworker.vendorId,
      vendorName: grant.coworker.vendor.name,
      vendorTrustTier: grant.coworker.vendor.trustTier,
      legacyUnrestricted: grant.coworker.legacyUnrestricted,
    },
  };
}
