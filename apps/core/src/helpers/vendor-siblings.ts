import { type Prisma, TaskStatus } from "@sokosumi/database";

interface CoworkerAuthorizedTaskWhereParams {
  taskId: string;
  coworkerId: string;
  vendorId: string;
  workspaceId?: string | null;
  /** True only for grandfathered Mainnet legacyUnrestricted coworkers. */
  allowVendorSiblings?: boolean;
}

/**
 * Single-task coworker read/list filter: assignee (plus same-vendor sibling only
 * when `allowVendorSiblings` is true), non-DRAFT.
 *
 * When `workspaceId` is omitted (bare coworker, no `X-Context-*` headers), the filter
 * is vendor-wide for legacy coworkers or strictly own-assigned otherwise.
 */
export function buildCoworkerAuthorizedTaskWhere(
  params: CoworkerAuthorizedTaskWhereParams,
): Prisma.TaskWhereInput {
  return {
    id: params.taskId,
    archivedAt: null,
    ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
    ...buildCoworkerSiblingTaskListFilter({
      coworkerId: params.coworkerId,
      vendorId: params.vendorId,
      allowVendorSiblings: params.allowVendorSiblings,
    }),
  };
}

interface CoworkerSiblingTaskListAccessParams {
  coworkerId: string;
  vendorId: string;
  /** True only for grandfathered Mainnet legacyUnrestricted coworkers. */
  allowVendorSiblings?: boolean;
}

/**
 * Coworker task lists: assignee tasks, plus same-vendor siblings only when
 * `allowVendorSiblings` is true (non-DRAFT).
 */
export function buildCoworkerSiblingTaskListFilter(
  params: CoworkerSiblingTaskListAccessParams,
): Prisma.TaskWhereInput {
  if (params.allowVendorSiblings === false) {
    return {
      status: { not: TaskStatus.DRAFT },
      assigneeId: params.coworkerId,
    };
  }
  return {
    status: { not: TaskStatus.DRAFT },
    OR: [
      { assigneeId: params.coworkerId },
      {
        assigneeId: { not: params.coworkerId },
        assignee: {
          vendorId: params.vendorId,
        },
      },
    ],
  };
}
