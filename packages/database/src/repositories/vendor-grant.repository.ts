import { SERVICEPLAN_VENDOR_ID } from "../constants/vendor.js";
import {
  type Prisma,
  VendorGrantStatus,
  VendorPermission,
} from "../generated/prisma/client.js";
import { isPrismaUniqueViolation } from "../helpers/prisma-unique-violation.js";

const serviceplanGrantCache = {
  checkedWorkspaceIds: new Set<string>(),
  vendorMissing: false,
};

function markServiceplanGrantChecked(workspaceId: string): void {
  serviceplanGrantCache.checkedWorkspaceIds.add(workspaceId);
}

export function clearServiceplanGrantWorkspaceCacheForTests(): void {
  serviceplanGrantCache.checkedWorkspaceIds.clear();
  serviceplanGrantCache.vendorMissing = false;
}

export const vendorGrantRepository = {
  /**
   * Grants Serviceplan workspace access when a workspace is first created.
   * Skips when a grant row already exists so user denials/revocations are preserved.
   * In-process cache is a perf hint only; entries are set for committed reads (existing
   * row or unique race), never for uncommitted creates.
   * A missing vendor is cached across workspaces until the instance restarts.
   */
  async ensureServiceplanWorkspaceGrantOnCreate({
    workspaceId,
    resolvedByUserId,
    tx,
  }: {
    workspaceId: string;
    resolvedByUserId: string | null;
    tx: Prisma.TransactionClient;
  }): Promise<void> {
    if (
      serviceplanGrantCache.vendorMissing ||
      serviceplanGrantCache.checkedWorkspaceIds.has(workspaceId)
    ) {
      return;
    }

    const existingGrant = await tx.vendorGrant.findUnique({
      where: {
        vendorId_workspaceId: {
          vendorId: SERVICEPLAN_VENDOR_ID,
          workspaceId,
        },
      },
      select: { id: true },
    });

    if (existingGrant) {
      markServiceplanGrantChecked(workspaceId);
      return;
    }

    const vendor = await tx.vendor.findUnique({
      where: { id: SERVICEPLAN_VENDOR_ID },
      select: { id: true },
    });

    if (!vendor) {
      serviceplanGrantCache.vendorMissing = true;
      return;
    }

    const now = new Date();

    try {
      await tx.vendorGrant.create({
        data: {
          vendorId: SERVICEPLAN_VENDOR_ID,
          workspaceId,
          permission: VendorPermission.workspace,
          status: VendorGrantStatus.GRANTED,
          resolvedAt: now,
          resolvedById: resolvedByUserId,
          grantedOnWorkspaceCreate: true,
        },
      });
      // Do not cache here: outer transaction may still roll back.
    } catch (error) {
      if (isPrismaUniqueViolation(error)) {
        markServiceplanGrantChecked(workspaceId);
        return;
      }

      throw error;
    }
  },
};
