import { MemberRole, type SharedDb } from "@sokosumi/database";

import { forbidden } from "@/helpers/error";
import prisma from "@/lib/db/prisma";

/**
 * Resolves the workspace that owns the billing ledger for a payer
 * (`organizationId` when org-billed, else personal `ownerId`). When a Task is
 * moved across workspaces, `Task.workspaceId` changes while billing stays on
 * the original payer; Spend Guard must authorize against this billing workspace.
 */
export async function resolveBillingWorkspaceId(
  params: {
    ownerId: string | null;
    organizationId: string | null;
    fallbackWorkspaceId: string;
  },
  tx?: SharedDb,
): Promise<string>;
export async function resolveBillingWorkspaceId(
  params: {
    ownerId: string | null;
    organizationId: string | null;
    fallbackWorkspaceId: string | null;
  },
  tx?: SharedDb,
): Promise<string | null>;
export async function resolveBillingWorkspaceId(
  params: {
    ownerId: string | null;
    organizationId: string | null;
    fallbackWorkspaceId: string | null;
  },
  tx: SharedDb = prisma,
): Promise<string | null> {
  if (params.organizationId) {
    const orgWorkspace = await tx.workspace.findFirst({
      where: { organizationId: params.organizationId },
      select: { id: true },
    });
    return orgWorkspace?.id ?? params.fallbackWorkspaceId;
  }
  if (params.ownerId) {
    const personalWorkspace = await tx.workspace.findFirst({
      where: { userId: params.ownerId, organizationId: null },
      select: { id: true },
    });
    return personalWorkspace?.id ?? params.fallbackWorkspaceId;
  }
  return params.fallbackWorkspaceId;
}

/**
 * Returns whether `userId` is an OWNER or ADMIN of the specific `workspaceId`
 * (or the owner of a personal workspace where `workspace.organizationId === null`).
 */
export async function isWorkspaceAdminForWorkspace(
  params: { workspaceId: string; userId: string },
  tx: SharedDb = prisma,
): Promise<boolean> {
  const workspace = await tx.workspace.findUnique({
    where: { id: params.workspaceId },
    select: { userId: true, organizationId: true },
  });
  if (!workspace) {
    return false;
  }
  if (workspace.organizationId) {
    const member = await tx.member.findUnique({
      where: {
        userId_organizationId: {
          userId: params.userId,
          organizationId: workspace.organizationId,
        },
      },
      select: { role: true },
    });
    return (
      member?.role === MemberRole.OWNER || member?.role === MemberRole.ADMIN
    );
  }
  return workspace.userId === params.userId;
}

/**
 * Returns whether `userId` is currently a member of `workspaceId` (an active
 * organization Member for org workspaces, or the owner of a personal workspace).
 */
export async function isWorkspaceMemberForWorkspace(
  params: { workspaceId: string; userId: string },
  tx: SharedDb = prisma,
): Promise<boolean> {
  const workspace = await tx.workspace.findUnique({
    where: { id: params.workspaceId },
    select: { userId: true, organizationId: true },
  });
  if (!workspace) {
    return false;
  }
  if (workspace.organizationId) {
    const member = await tx.member.findUnique({
      where: {
        userId_organizationId: {
          userId: params.userId,
          organizationId: workspace.organizationId,
        },
      },
      select: { id: true },
    });
    return member !== null;
  }
  return workspace.userId === params.userId;
}

/**
 * Bounds a non-admin member's Task credit cap by the workspace CoworkerGrant
 * ceiling (`defaultTaskMaxCents ?? maxDailyCents`). Returns the bounded value
 * or throws 403 if a non-admin tries to remove the cap while enabling
 * `autoApproveSpendWithinCap` on a restricted third-party coworker.
 */
export async function boundTaskCapForActor(
  params: {
    coworkerId: string | null | undefined;
    billingWorkspaceId: string;
    isWorkspaceAdmin: boolean;
    maxCents: bigint | null;
    autoApproveSpendWithinCap: boolean;
  },
  tx: SharedDb = prisma,
): Promise<bigint | null> {
  if (params.isWorkspaceAdmin || !params.coworkerId) {
    return params.maxCents;
  }
  const grant = await tx.coworkerGrant.findUnique({
    where: {
      coworkerId_workspaceId: {
        coworkerId: params.coworkerId,
        workspaceId: params.billingWorkspaceId,
      },
    },
  });
  const caps = [
    grant?.defaultTaskMaxCents,
    grant?.maxDailyCents,
    grant?.maxMonthlyCents,
    grant?.maxPerChargeCents,
  ].filter((value): value is bigint => value !== null && value !== undefined);
  const ceiling =
    caps.length > 0
      ? caps.reduce((min, value) => (value < min ? value : min))
      : null;
  if (ceiling === null) {
    if (params.autoApproveSpendWithinCap) {
      throw forbidden(
        "Only a workspace owner or admin may enable auto-approve spend when no Coworker grant cap ceiling is configured",
      );
    }
    return params.maxCents;
  }
  if (params.maxCents === null) {
    if (params.autoApproveSpendWithinCap) {
      throw forbidden(
        "Only a workspace owner or admin may enable uncapped auto-approve spend above the Coworker grant ceiling",
      );
    }
    return null;
  }
  if (params.maxCents > ceiling) {
    return ceiling;
  }
  return params.maxCents;
}

/**
 * Transaction-scoped advisory lock shared between Spend Guard and every
 * CoworkerGrant mutation (pause, resume, revoke, scope/cap updates).
 * Must be called inside an open database transaction so the lock holds until commit.
 */
export async function lockCoworkerGrantPolicy(
  params: { coworkerId: string; workspaceId: string },
  tx: SharedDb,
): Promise<void> {
  const key = `coworker_spend_guard:${params.coworkerId}:${params.workspaceId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}::TEXT, 0))`;
}

/**
 * Non-blocking variant of {@link lockCoworkerGrantPolicy}. Used when a Task's
 * placement workspace changes concurrently under READ COMMITTED after the Task
 * lock is already held: never waits out-of-order, preventing ABBA deadlocks.
 */
export async function tryLockCoworkerGrantPolicy(
  params: { coworkerId: string; workspaceId: string },
  tx: SharedDb,
): Promise<boolean> {
  const key = `coworker_spend_guard:${params.coworkerId}:${params.workspaceId}`;
  const [row] = await tx.$queryRaw<Array<{ locked: boolean }>>`
    SELECT pg_try_advisory_xact_lock(hashtextextended(${key}::TEXT, 0)) AS "locked"
  `;
  return row?.locked === true;
}

/**
 * Acquires grant policy locks for multiple workspaces (e.g. billing + placement
 * on a moved Task) in deterministic lexicographical order to avoid deadlocks.
 */
export async function lockCoworkerGrantPolicies(
  params: { coworkerId: string; workspaceIds: readonly string[] },
  tx: SharedDb,
): Promise<void> {
  const uniqueSorted = [...new Set(params.workspaceIds)].sort();
  for (const workspaceId of uniqueSorted) {
    await lockCoworkerGrantPolicy(
      { coworkerId: params.coworkerId, workspaceId },
      tx,
    );
  }
}

/**
 * Transaction-scoped advisory lock shared between Spend Guard and Task budget /
 * placement writers (PATCH budget edits, spend-approval auto-approve, workspace move).
 */
export async function lockTaskSpendPolicy(
  taskId: string,
  tx: SharedDb,
): Promise<void> {
  const key = `coworker_spend_guard_task:${taskId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}::TEXT, 0))`;
}
