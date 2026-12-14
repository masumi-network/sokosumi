import { MemberRole, type Prisma } from "@sokosumi/database";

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
  tx?: Prisma.TransactionClient,
): Promise<string>;
export async function resolveBillingWorkspaceId(
  params: {
    ownerId: string | null;
    organizationId: string | null;
    fallbackWorkspaceId: string | null;
  },
  tx?: Prisma.TransactionClient,
): Promise<string | null>;
export async function resolveBillingWorkspaceId(
  params: {
    ownerId: string | null;
    organizationId: string | null;
    fallbackWorkspaceId: string | null;
  },
  tx: Prisma.TransactionClient = prisma,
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
  tx: Prisma.TransactionClient = prisma,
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
  tx: Prisma.TransactionClient = prisma,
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
  const ceiling = grant?.defaultTaskMaxCents ?? grant?.maxDailyCents ?? null;
  if (ceiling === null) {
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
