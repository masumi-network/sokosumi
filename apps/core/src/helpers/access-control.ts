import {
  CoworkerWorkspaceAccessStatus,
  type Job,
  MemberRole,
  type Prisma,
  type Task,
  TaskStatus,
  TaskVisibility,
  VendorGrantStatus,
} from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import {
  assertMainnetScope,
  type NetworkScope,
  networkUsesSharedSchema,
  type SharedDb,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { EnvVariables } from "@/lib/hono";
import {
  type AuthenticationContext,
  type CoworkerAuthenticationContext,
  isPersonalSokoBotAuthContext,
  isUserAuthContext,
  requireCoworkerAuthContext,
  requireUserContext,
  type UserContext,
} from "@/middleware/auth";

import {
  requireWorkspaceContext,
  type WorkspaceContext,
} from "@/middleware/workspace";
import type { CoworkerCapability } from "./coworker-capability";
import { isRestrictedThirdPartyCoworker } from "./coworker-credit-safety";
import { isWorkspaceMemberForWorkspace } from "./coworker-grant-workspace";
import { resolveBillingWorkspaceId } from "./coworker-grants";
import { assertCoworkerGrantNotBlocked } from "./coworker-spend-guard";
import { badRequest, forbidden, notFound } from "./error";
import { resolveMemberOrganizationById } from "./organization";
import { requireAssignedOrganizationSeat } from "./organization-assigned-seat";
import {
  buildHumanJobParentVisibilitySql,
  buildHumanJobParentVisibilityWhere,
  buildHumanTaskVisibilityWhere,
  buildSokoBotOwnerTaskVisibilityWhere,
  isPrivateTaskVisibleToCoworker,
} from "./task-visibility";
import {
  getWorkspaceGrant,
  requestWorkspaceGrantCommitted,
  requireTaskNotParked,
  throwGrantAccessError,
} from "./vendor-grants";
import { buildCoworkerAuthorizedTaskWhere } from "./vendor-siblings";

// -----------------------------------------------------------------------------
// Ownership (the authenticated user is the work's Owner, ADR 0057)
//
// `ownerId` outlives a membership, so an Owner acts on work only while they
// belong to its workspace.
// -----------------------------------------------------------------------------

/**
 * What a member does to work: `edit` changes it, `manage` deletes, moves or
 * refunds it. Both belong to the Owner. Work without an Owner belongs to its
 * workspace's organization instead: any seated member may edit it, and only
 * an Organization owner or admin may manage it.
 */
export type WorkRight = "edit" | "manage";

/**
 * The {@link WorkRight} on work without an Owner; owned work passes
 * untouched. Only public organization work can be in that state; a personal
 * workspace has nobody to hand it to, so it is refused there.
 *
 * @throws {forbidden} If the work has no Owner and the user is not a member
 *   with the right
 */
export async function requireRightOnWorkWithoutOwner(
  userId: string,
  work: { ownerId: string | null; workspaceId: string },
  right: WorkRight,
  tx: SharedDb = prisma,
): Promise<void> {
  if (work.ownerId !== null) {
    return;
  }
  const organizationId = await readWorkspaceOrganizationId(
    work.workspaceId,
    tx,
  );
  if (!organizationId) {
    throw forbidden("This work has no Owner");
  }
  // Both rights need a Seat (ADR 0020), which also refuses non-members.
  await requireAssignedOrganizationSeat(userId, organizationId, tx);
  if (right === "edit") {
    return;
  }
  const { role } = await resolveMemberOrganizationById({
    id: organizationId,
    userId,
    tx,
  });
  if (role !== MemberRole.OWNER && role !== MemberRole.ADMIN) {
    throw forbidden(
      "Only an Organization owner or admin can delete, move or refund work without an Owner",
      { kind: CORE_API_ERROR_KINDS.ORGANIZATION_ROLE_FORBIDDEN },
    );
  }
}

/**
 * A personal workspace has nobody to hand work without an Owner to, so such
 * work cannot move there.
 *
 * @throws {badRequest} If the work has no Owner and the target is a personal
 *   workspace (`null`)
 */
export function requireOwnerForPersonalWorkspace(
  work: { ownerId: string | null },
  targetOrganizationId: string | null,
): void {
  if (targetOrganizationId === null && work.ownerId === null) {
    throw badRequest(
      "Work without an Owner cannot move to a personal workspace",
    );
  }
}

/** Whether someone other than `userId` owns the work. */
function isOwnedBySomeoneElse(
  work: { ownerId: string | null },
  userId: string,
): boolean {
  return work.ownerId !== null && work.ownerId !== userId;
}

/** Workspaces the user belongs to: their own, or one of their organizations. */
function buildWorkspaceMemberWhere(userId: string): Prisma.WorkspaceWhereInput {
  return {
    OR: [{ userId }, { organization: { members: { some: { userId } } } }],
  };
}

/**
 * Validates that the job exists, is owned by the authenticated user, and is in
 * a workspace they belong to.
 *
 * @throws {forbidden} If the job is not owned by the user, or they left its
 *   workspace
 */
export async function requireJobOwnership(
  userContext: UserContext,
  jobId: string,
  scope: NetworkScope,
  sharedTx?: SharedDb,
): Promise<Job> {
  const txNetworkDb = sharedTx ? sharedTxAsNetworkDb(scope, sharedTx) : null;
  const job =
    sharedTx && !txNetworkDb
      ? (
          await sharedTx.$queryRaw<Job[]>`
            SELECT *
            FROM ${scope.networkTable("Job")}
            WHERE "id" = ${jobId} AND "ownerId" = ${userContext.userId}
            LIMIT 1
          `
        )[0]
      : await (txNetworkDb ?? scope.networkDb).job.findFirst({
          where: {
            id: jobId,
            ownerId: userContext.userId,
          },
        });

  if (
    !job ||
    !(await isWorkspaceMemberForWorkspace(
      { workspaceId: job.workspaceId, userId: userContext.userId },
      sharedTx ?? scope.sharedDb,
    ))
  ) {
    throw forbidden("You can only access your own jobs");
  }
  return job;
}

/**
 * Validates that the task exists, is not archived, is owned by the authenticated user, and is in a workspace they belong to.
 *
 * @throws {notFound} If the task does not exist, is not owned by the user, or they left its workspace
 */
export async function requireTaskOwnership(
  userContext: UserContext,
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Task> {
  const task = await tx.task.findFirst({
    where: {
      id: taskId,
      ownerId: userContext.userId,
      archivedAt: null,
      workspace: buildWorkspaceMemberWhere(userContext.userId),
    },
  });

  if (!task) {
    throw notFound("Task not found");
  }

  return task;
}

/**
 * Moving a Task to another workspace belongs to its Owner, and a Task without
 * an Owner needs an Organization owner or admin. Unlike other Task writes, a
 * member may not move a Task someone else owns: it would take the Task away
 * from them.
 *
 * @throws {notFound} If the task is missing, archived, outside the user's
 *   workspaces, or someone else owns it
 * @throws {forbidden} If it has no Owner and the user may not manage it
 */
export async function requireTaskMoveAccess(
  userContext: UserContext,
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Task> {
  const task = await tx.task.findFirst({
    where: {
      id: taskId,
      archivedAt: null,
      workspace: buildWorkspaceMemberWhere(userContext.userId),
    },
  });

  if (!task || isOwnedBySomeoneElse(task, userContext.userId)) {
    throw notFound("Task not found");
  }
  await requireRightOnWorkWithoutOwner(userContext.userId, task, "manage", tx);
  return task;
}

/**
 * Who may act on a Task: its owner while they belong to its workspace, or any
 * member of the Task's organization when the Task is public. Private Tasks stay
 * owner-only (SOK-1046), and a personal-workspace Task has no organization, so
 * only its owner matches.
 */
export function buildTaskWriteAccessWhere(
  userId: string,
): Prisma.TaskWhereInput {
  return {
    OR: [
      { ownerId: userId, workspace: buildWorkspaceMemberWhere(userId) },
      {
        visibility: TaskVisibility.PUBLIC,
        workspace: { organization: { members: { some: { userId } } } },
      },
    ],
  };
}

/**
 * Organization whose workspace holds a Task or Job, null for a personal
 * workspace. `Task.organizationId` is the billing org and stays put when the
 * task moves, so a seat check against it misses the workspace the member is
 * acting in.
 */
export async function readWorkspaceOrganizationId(
  workspaceId: string,
  tx: SharedDb,
): Promise<string | null> {
  const placement = await tx.workspace.findUnique({
    where: { id: workspaceId },
    select: { organizationId: true },
  });
  return placement?.organizationId ?? null;
}

/**
 * Validates that the task exists, is not archived, and the user may act on it
 * ({@link buildTaskWriteAccessWhere}). A member who is not the owner also needs
 * an assigned seat in the task's workspace organization. Deleting a Task
 * without an Owner (`right: "manage"`) needs an Organization
 * owner or admin. Parked (`GRANT_PENDING`) Tasks pass; mutations that must not
 * run on them use {@link requireMutableTaskWriteAccess}.
 *
 * @throws {notFound} If the task does not exist or the user may not act on it
 * @throws {forbidden} If a non-owner member has no assigned seat, or may not
 *   manage a Task without an Owner
 */
export async function requireTaskWriteAccess(
  userContext: UserContext,
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
  {
    right = "edit",
    archived = false,
  }: { right?: WorkRight; archived?: boolean } = {},
): Promise<Task> {
  const task = await tx.task.findFirst({
    where: {
      id: taskId,
      archivedAt: archived ? { not: null } : null,
      ...buildTaskWriteAccessWhere(userContext.userId),
    },
  });

  if (!task) {
    throw notFound("Task not found");
  }

  if (task.ownerId !== userContext.userId) {
    const placementOrganizationId = await readWorkspaceOrganizationId(
      task.workspaceId,
      tx,
    );
    if (!placementOrganizationId) {
      throw notFound("Task not found");
    }
    await requireAssignedOrganizationSeat(
      userContext.userId,
      placementOrganizationId,
      tx,
    );
    if (right === "manage") {
      await requireRightOnWorkWithoutOwner(userContext.userId, task, right, tx);
    }
  }

  return task;
}

/**
 * Mutations that must not run while the task is parked awaiting vendor
 * workspace grant approval (metadata, links, share, …).
 */
export async function requireMutableTaskWriteAccess(
  userContext: UserContext,
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Task> {
  const task = await requireTaskWriteAccess(userContext, taskId, tx);
  requireTaskNotParked(task);
  return task;
}

// -----------------------------------------------------------------------------
// Coworker capability (usable coworker + capability / assignment readiness)
// -----------------------------------------------------------------------------

/**
 * Human-side usability in a workspace: not archived AND (global whitelist OR
 * GRANTED CoworkerWorkspaceAccess for this workspace).
 */
export function buildCoworkerUsableInWorkspaceWhere(
  workspaceId: string,
): Prisma.CoworkerWhereInput {
  return {
    archivedAt: null,
    OR: [
      { isWhitelisted: true },
      {
        workspaceAccess: {
          some: {
            workspaceId,
            status: CoworkerWorkspaceAccessStatus.GRANTED,
          },
        },
      },
    ],
  };
}

/**
 * Chat baseURL must be present and non-empty (spec: usability rule).
 * Does not reject whitespace-only strings at SQL layer — callers that need
 * that also run {@link hasNonEmptyBaseUrl}.
 */
export function buildCoworkerNonEmptyBaseUrlWhere(): Prisma.CoworkerWhereInput {
  return {
    AND: [{ baseURL: { not: null } }, { baseURL: { not: "" } }],
  };
}

export function hasNonEmptyBaseUrl(
  baseURL: string | null | undefined,
): baseURL is string {
  return typeof baseURL === "string" && baseURL.trim().length > 0;
}

/**
 * Actor API-key paths: active (non-archived) + capability only.
 * No global whitelist and no workspace-access row required.
 */
async function findActiveCoworkerByCapability(
  coworkerId: string,
  capability: CoworkerCapability,
  tx: SharedDb = prisma,
  options?: {
    requireBaseUrl?: boolean;
  },
) {
  return await tx.coworker.findFirst({
    where: {
      id: coworkerId,
      archivedAt: null,
      capabilities: {
        has: capability,
      },
      ...(options?.requireBaseUrl ? buildCoworkerNonEmptyBaseUrlWhere() : {}),
    },
    select: {
      id: true,
      slug: true,
      baseURL: true,
    },
  });
}

/**
 * Human pick/use in a workspace: whitelist OR GRANTED access, plus capability.
 */
export async function findUsableCoworkerByCapabilityInWorkspace(
  coworkerId: string,
  workspaceId: string,
  capability: CoworkerCapability,
  tx: Prisma.TransactionClient = prisma,
  options?: {
    requireBaseUrl?: boolean;
  },
): Promise<{ id: string; slug: string; baseURL: string | null } | null> {
  return await tx.coworker.findFirst({
    where: {
      id: coworkerId,
      ...buildCoworkerUsableInWorkspaceWhere(workspaceId),
      capabilities: {
        has: capability,
      },
      ...(options?.requireBaseUrl ? buildCoworkerNonEmptyBaseUrlWhere() : {}),
    },
    select: {
      id: true,
      slug: true,
      baseURL: true,
    },
  });
}

/**
 * Actor routes: active + capability. No whitelist / workspace access gate.
 */
export async function requireCoworkerCapability(
  coworkerId: string,
  capability: CoworkerCapability,
  tx: SharedDb = prisma,
): Promise<void> {
  const coworker = await findActiveCoworkerByCapability(
    coworkerId,
    capability,
    tx,
  );

  if (!coworker) {
    throw forbidden(`Coworker is not allowed to use ${capability}`);
  }
}

/**
 * Human chat-in-workspace: whitelist OR GRANTED access, chat capability, baseURL.
 */
export async function requireCoworkerChatCapabilityInWorkspace(
  coworkerId: string,
  workspaceId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<{
  id: string;
  slug: string;
  baseURL: string | null;
}> {
  const coworker = await findUsableCoworkerByCapabilityInWorkspace(
    coworkerId,
    workspaceId,
    "chat",
    tx,
    {
      requireBaseUrl: true,
    },
  );

  if (!coworker || !hasNonEmptyBaseUrl(coworker.baseURL)) {
    throw forbidden("Coworker chat is not available");
  }

  return coworker;
}

/**
 * Who is putting the coworker on the task. `null` means the assignee is not
 * changing (a workspace move re-checks the existing one), so no new tasking
 * authority is being exercised.
 */
export type TaskAssigner =
  | { kind: "user"; userId: string }
  | { kind: "soko_bot"; sokoBotId: string }
  | { kind: "other" }
  | null;

/**
 * Human task assign: marketplace coworker must be usable in the target
 * workspace and have the tasks capability. Personal assistants are assigned
 * via `requireTaskAssignableSokoBot` ({@link ./soko-bot-task-assign}).
 */
export async function requireTaskAssignableCoworker(
  coworkerId: string,
  workspaceId: string,
  tx: Prisma.TransactionClient = prisma,
  _assigner: TaskAssigner = null,
): Promise<void> {
  const coworker = await findUsableCoworkerByCapabilityInWorkspace(
    coworkerId,
    workspaceId,
    "tasks",
    tx,
  );

  if (!coworker) {
    // Covers missing, archived, no tasks capability, and no whitelist/GRANTED
    // access in this workspace (including task moves into a foreign workspace).
    throw notFound("Coworker is not usable in this workspace");
  }
}

/**
 * Human task assign: the user must belong to the target workspace.
 * Personal workspace: the workspace owner. Org workspace: any member.
 */
export async function requireTaskAssignableUser(
  userId: string,
  workspaceId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<void> {
  const workspace = await tx.workspace.findUnique({
    where: { id: workspaceId },
    select: { userId: true, organizationId: true },
  });

  if (!workspace) {
    throw notFound("User is not a member of this workspace");
  }

  if (workspace.userId === userId) {
    return;
  }

  if (!workspace.organizationId) {
    throw notFound("User is not a member of this workspace");
  }

  const membership = await tx.member.findFirst({
    where: {
      organizationId: workspace.organizationId,
      userId,
    },
    select: { id: true },
  });

  if (!membership) {
    throw notFound("User is not a member of this workspace");
  }
}

// -----------------------------------------------------------------------------
// Task collaboration (user ownership or coworker on assigned task)
// -----------------------------------------------------------------------------

/**
 * Passes only when access is already GRANTED. DENIED/REVOKED never reopen.
 * A missing grant is requested first (approvers are notified on creation);
 * missing or pending access always throws `grant_required`, so callers retry
 * after a human approves.
 */
export async function requireGrantedWorkspaceAccessOrRequest(params: {
  vendorId: string;
  workspaceId: string;
  requestedByUserId: string | null;
  grant: Awaited<ReturnType<typeof getWorkspaceGrant>>;
}): Promise<void> {
  const { vendorId, workspaceId, requestedByUserId, grant } = params;

  if (grant?.status === VendorGrantStatus.GRANTED) {
    return;
  }

  if (
    grant?.status === VendorGrantStatus.DENIED ||
    grant?.status === VendorGrantStatus.REVOKED
  ) {
    throwGrantAccessError(grant.status);
  }

  const { grant: grantAfterRequest } = await requestWorkspaceGrantCommitted({
    vendorId,
    workspaceId,
    requestedByUserId,
  });

  if (grantAfterRequest.status === VendorGrantStatus.GRANTED) {
    return;
  }

  throwGrantAccessError(grantAfterRequest.status);
}

async function assertCoworkerGrantNotBlockedForTask(
  authContext: CoworkerAuthenticationContext,
  task: Pick<Task, "ownerId" | "organizationId" | "workspaceId">,
  tx: Prisma.TransactionClient,
): Promise<void> {
  const effectiveNetwork = authContext.requestNetwork ?? "preprod";
  if (!isRestrictedThirdPartyCoworker(authContext, effectiveNetwork)) {
    return;
  }
  const billingWorkspaceId = await resolveBillingWorkspaceId(
    {
      ownerId: task.ownerId,
      organizationId: task.organizationId,
      fallbackWorkspaceId: task.workspaceId,
    },
    tx,
  );
  await assertCoworkerGrantNotBlocked({
    authContext,
    workspaceId: task.workspaceId,
    billingWorkspaceId,
    network: effectiveNetwork,
    tx,
  });
}

async function requireCoworkerTaskRead(
  authContext: CoworkerAuthenticationContext,
  taskId: string,
  workspaceId: string | null,
  tx?: Prisma.TransactionClient,
): Promise<Task>;
async function requireCoworkerTaskRead<I extends Prisma.TaskInclude>(
  authContext: CoworkerAuthenticationContext,
  taskId: string,
  workspaceId: string | null,
  tx: Prisma.TransactionClient,
  include: I,
): Promise<Prisma.TaskGetPayload<{ include: I }>>;
async function requireCoworkerTaskRead(
  authContext: CoworkerAuthenticationContext,
  taskId: string,
  workspaceId: string | null,
  tx: Prisma.TransactionClient = prisma,
  include?: Prisma.TaskInclude,
): Promise<Task> {
  await requireCoworkerCapability(authContext.coworkerId, "tasks", tx);

  const allowVendorSiblings = !isRestrictedThirdPartyCoworker(authContext);
  const baselineTask = await tx.task.findFirst({
    where: buildCoworkerAuthorizedTaskWhere({
      taskId,
      coworkerId: authContext.coworkerId,
      vendorId: authContext.vendorId,
      workspaceId,
      allowVendorSiblings,
    }),
    ...(include ? { include } : {}),
  });

  if (baselineTask) {
    await assertCoworkerGrantNotBlockedForTask(authContext, baselineTask, tx);
    return baselineTask;
  }

  if (!workspaceId) {
    throw notFound("Task not found");
  }

  const task = await tx.task.findFirst({
    where: {
      id: taskId,
      workspaceId,
      archivedAt: null,
      status: { not: TaskStatus.DRAFT },
    },
    ...(include ? { include } : {}),
  });

  if (!task) {
    throw notFound("Task not found");
  }

  if (task.visibility === TaskVisibility.PRIVATE) {
    const assignee =
      task.assigneeId != null
        ? await tx.coworker.findUnique({
            where: { id: task.assigneeId },
            select: { vendorId: true },
          })
        : null;

    if (
      !isPrivateTaskVisibleToCoworker(
        {
          visibility: task.visibility,
          assigneeId: task.assigneeId,
          assignee,
        },
        {
          coworkerId: authContext.coworkerId,
          vendorId: authContext.vendorId,
          allowVendorSiblings,
        },
      )
    ) {
      throw notFound("Task not found");
    }
  }

  const grant = await getWorkspaceGrant(
    {
      vendorId: authContext.vendorId,
      workspaceId,
    },
    tx,
  );

  await requireGrantedWorkspaceAccessOrRequest({
    vendorId: authContext.vendorId,
    workspaceId,
    requestedByUserId: authContext.context?.userId ?? null,
    grant,
  });

  await assertCoworkerGrantNotBlockedForTask(authContext, task, tx);
  return task;
}

/**
 * Coworker branch of task read: tasks capability, task exists (non-draft), and assignment to this coworker.
 */
async function requireCoworkerAssignedTaskRead(
  authContext: CoworkerAuthenticationContext,
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Task> {
  await requireCoworkerCapability(authContext.coworkerId, "tasks", tx);

  const task = await tx.task.findUnique({
    where: {
      id: taskId,
      status: { not: TaskStatus.DRAFT },
      archivedAt: null,
    },
  });
  if (!task) {
    throw notFound("Task not found");
  }
  if (task.assigneeId !== authContext.coworkerId) {
    throw forbidden("You can only access tasks assigned to your coworker");
  }

  // Enforce pause/revoke/expiry kill switches on contextless Task reads too.
  await assertCoworkerGrantNotBlockedForTask(authContext, task, tx);

  return task;
}

async function requireSokoBotTaskRead(
  sokoBotId: string,
  ownerUserId: string,
  taskId: string,
  workspaceId: string,
  tx?: SharedDb,
): Promise<Task>;
async function requireSokoBotTaskRead<I extends Prisma.TaskInclude>(
  sokoBotId: string,
  ownerUserId: string,
  taskId: string,
  workspaceId: string,
  tx: SharedDb,
  include: I,
): Promise<Prisma.TaskGetPayload<{ include: I }>>;
async function requireSokoBotTaskRead(
  sokoBotId: string,
  ownerUserId: string,
  taskId: string,
  workspaceId: string,
  tx: SharedDb = prisma,
  include?: Prisma.TaskInclude,
): Promise<Task> {
  const task = await tx.task.findFirst({
    where: {
      id: taskId,
      workspaceId,
      assigneeSokoBotId: sokoBotId,
      status: { not: TaskStatus.DRAFT },
      archivedAt: null,
      ...buildSokoBotOwnerTaskVisibilityWhere(ownerUserId),
    },
    ...(include ? { include } : {}),
  });

  if (!task) {
    throw notFound("Task not found");
  }

  return task;
}

/**
 * Coworker branch of task collaboration: tasks capability, task exists (non-draft), and assignment to this coworker.
 *
 * @param authContext - The authenticated coworker context
 * @param taskId - The task ID to fetch and validate
 * @param tx - Optional Prisma transaction client for transaction support
 * @returns The validated task when collaboration is permitted
 * @throws {notFound} If the task does not exist
 * @throws {forbidden} If the coworker lacks capability or is not assigned to the task
 *
 * @example
 * const task = await requireCoworkerTaskCollaboration(authContext, taskId);
 *
 * @example
 * await prisma.$transaction(async (tx) => {
 *   const task = await requireCoworkerTaskCollaboration(authContext, taskId, tx);
 *   // ... additional operations
 * });
 */
export async function requireCoworkerTaskCollaboration(
  authContext: CoworkerAuthenticationContext,
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Task> {
  const task = await requireCoworkerAssignedTaskRead(authContext, taskId, tx);
  requireTaskNotParked(task);
  return task;
}

/**
 * Collaboration access: the authenticated user must have write access to the task ({@link requireTaskWriteAccess}), or the authenticated coworker must be allowed on the task (tasks capability + assignment).
 */
export async function requireTaskCollaboration(
  authContext: AuthenticationContext,
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Task> {
  if (isUserAuthContext(authContext)) {
    const userContext = requireUserContext(authContext);
    const task = await requireTaskWriteAccess(userContext, taskId, tx);
    requireTaskNotParked(task);
    return task;
  }

  if (isPersonalSokoBotAuthContext(authContext)) {
    const task = await requireSokoBotTaskRead(
      authContext.sokoBotId,
      authContext.userId,
      taskId,
      authContext.workspaceId,
      tx,
    );
    requireTaskNotParked(task);
    return task;
  }

  const coworker = requireCoworkerAuthContext(authContext);
  if (coworker.context) {
    await requireCoworkerCapability(coworker.coworkerId, "tasks", tx);

    const task = await requireTaskOwnership(
      {
        source: "context",
        userId: coworker.context.userId,
        organizationId: coworker.context.organizationId,
      },
      taskId,
      tx,
    );

    if (task.assigneeId !== coworker.coworkerId) {
      throw forbidden("You can only act on tasks assigned to your coworker");
    }

    requireTaskNotParked(task);
    return task;
  }

  return await requireCoworkerTaskCollaboration(coworker, taskId, tx);
}

export async function requireTaskCommentAccess(
  vars: EnvVariables["Variables"],
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Task> {
  const { authContext, workspaceContext } = vars;

  if (isUserAuthContext(authContext)) {
    const userContext = requireUserContext(authContext);
    const task = await requireTaskReadForWorkspace(
      requireWorkspaceContext(workspaceContext),
      taskId,
      tx,
      userContext.userId,
    );
    requireTaskNotParked(task);
    return task;
  }

  if (isPersonalSokoBotAuthContext(authContext)) {
    const task = await requireSokoBotTaskRead(
      authContext.sokoBotId,
      authContext.userId,
      taskId,
      authContext.workspaceId,
      tx,
    );
    requireTaskNotParked(task);
    return task;
  }

  const coworker = requireCoworkerAuthContext(authContext);
  const workspaceId =
    coworker.context && workspaceContext
      ? requireWorkspaceContext(workspaceContext).workspaceId
      : null;

  const task = await requireCoworkerTaskRead(coworker, taskId, workspaceId, tx);
  requireTaskNotParked(task);

  return task;
}

/**
 * Status-event writes (cancel included): task owner always, or any
 * org-workspace member for a task in that workspace, whoever the assignee is,
 * so assignment is routing, not a lock. Personal-workspace non-owners are
 * denied. Coworker actors use the same rules as
 * {@link requireTaskCollaboration}. No seat check here: the events route seats
 * every write except a cancel-only one.
 */
export async function requireTaskStatusWriteAccess(
  vars: EnvVariables["Variables"],
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Task> {
  const { authContext, workspaceContext } = vars;

  if (isUserAuthContext(authContext)) {
    const userContext = requireUserContext(authContext);
    const workspace = requireWorkspaceContext(workspaceContext);
    const task = await requireTaskReadForWorkspace(
      workspace,
      taskId,
      tx,
      userContext.userId,
    );
    requireTaskNotParked(task);

    if (task.ownerId === userContext.userId) {
      return task;
    }

    if (workspace.organizationId !== null) {
      return task;
    }

    throw notFound("Task not found");
  }

  return await requireTaskCollaboration(authContext, taskId, tx);
}

// -----------------------------------------------------------------------------
// Workspace-scoped reads (task/job in the active workspace)
// -----------------------------------------------------------------------------

/**
 * Workspace-scoped task read: task must belong to the active workspace.
 * When `readerUserId` is set (human reads), private Tasks owned by other
 * members are not found (SOK-1046). Call from handlers after
 * `requireWorkspaceContext`. For user or coworker reads from route vars, use
 * `requireTaskReadForRouteVars`.
 */
export async function requireTaskReadForWorkspace(
  workspaceContext: WorkspaceContext,
  taskId: string,
  tx?: Prisma.TransactionClient,
  readerUserId?: string,
): Promise<Task>;
export async function requireTaskReadForWorkspace<I extends Prisma.TaskInclude>(
  workspaceContext: WorkspaceContext,
  taskId: string,
  tx: Prisma.TransactionClient,
  readerUserId: string | undefined,
  include: I,
): Promise<Prisma.TaskGetPayload<{ include: I }>>;
export async function requireTaskReadForWorkspace(
  workspaceContext: WorkspaceContext,
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
  readerUserId?: string,
  include?: Prisma.TaskInclude,
): Promise<Task> {
  const { workspaceId } = workspaceContext;

  const task = await tx.task.findFirst({
    where: {
      id: taskId,
      archivedAt: null,
      workspaceId,
      ...(readerUserId ? buildHumanTaskVisibilityWhere(readerUserId) : {}),
    },
    ...(include ? { include } : {}),
  });

  if (!task) {
    throw notFound("Task not found");
  }

  return task;
}

/**
 * Task read for a workspace-scoped user or an assigned coworker with the tasks capability.
 * Pass the route `Variables` object (e.g. `c.var` from `OpenAPIHonoWithAuth`). Delegates to `requireTaskReadForWorkspace` or coworker assignment read helpers.
 */
export async function requireTaskReadForRouteVars(
  vars: EnvVariables["Variables"],
  taskId: string,
  tx?: Prisma.TransactionClient,
): Promise<Task>;
export async function requireTaskReadForRouteVars<I extends Prisma.TaskInclude>(
  vars: EnvVariables["Variables"],
  taskId: string,
  tx: Prisma.TransactionClient,
  include: I,
): Promise<Prisma.TaskGetPayload<{ include: I }>>;
export async function requireTaskReadForRouteVars(
  vars: EnvVariables["Variables"],
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
  include?: Prisma.TaskInclude,
): Promise<Task> {
  const { authContext, workspaceContext } = vars;

  if (isUserAuthContext(authContext)) {
    const userContext = requireUserContext(authContext);
    const workspace = requireWorkspaceContext(workspaceContext);
    if (include) {
      return await requireTaskReadForWorkspace(
        workspace,
        taskId,
        tx,
        userContext.userId,
        include,
      );
    }
    return await requireTaskReadForWorkspace(
      workspace,
      taskId,
      tx,
      userContext.userId,
    );
  }

  if (isPersonalSokoBotAuthContext(authContext)) {
    if (include) {
      return await requireSokoBotTaskRead(
        authContext.sokoBotId,
        authContext.userId,
        taskId,
        authContext.workspaceId,
        tx,
        include,
      );
    }
    return await requireSokoBotTaskRead(
      authContext.sokoBotId,
      authContext.userId,
      taskId,
      authContext.workspaceId,
      tx,
    );
  }

  const coworker = requireCoworkerAuthContext(authContext);
  const workspaceId =
    coworker.context && workspaceContext
      ? requireWorkspaceContext(workspaceContext).workspaceId
      : null;

  if (include) {
    return await requireCoworkerTaskRead(
      coworker,
      taskId,
      workspaceId,
      tx,
      include,
    );
  }

  return await requireCoworkerTaskRead(coworker, taskId, workspaceId, tx);
}

const taskWorkspaceMappingInclude = {
  workspace: { select: { organizationId: true } },
} as const;

interface TaskWorkspaceMapping {
  name: string;
  workspaceId: string;
  workspace: { organizationId: string | null };
}

/**
 * Resolve a task's workspace mapping for deep links.
 *
 * Session users may map a task in **any** workspace they can access (org
 * membership or personal-workspace owner). That is the GET used by the web
 * switch-workspace dialog. Do not replace this with
 * {@link requireTaskReadForRouteVars} — that helper is active-workspace
 * scoped and 404s the dialog case.
 *
 * Coworkers and Soko Bots keep the assigned-task read gate (not "any task
 * in the impersonated user's org").
 */
export async function requireTaskWorkspaceMapping(
  vars: EnvVariables["Variables"],
  taskId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<TaskWorkspaceMapping> {
  const { authContext } = vars;

  if (isUserAuthContext(authContext)) {
    requireUserContext(authContext);

    const task = await tx.task.findFirst({
      where: {
        id: taskId,
        archivedAt: null,
        ...buildHumanTaskVisibilityWhere(authContext.userId),
      },
      select: {
        name: true,
        ownerId: true,
        workspaceId: true,
        workspace: { select: { organizationId: true } },
      },
    });

    if (!task) {
      throw notFound("Task not found");
    }

    if (task.workspace.organizationId) {
      await resolveMemberOrganizationById({
        id: task.workspace.organizationId,
        userId: authContext.userId,
        tx,
      });
    } else if (task.ownerId !== authContext.userId) {
      throw forbidden("You do not have access to this task");
    }

    return {
      name: task.name,
      workspaceId: task.workspaceId,
      workspace: task.workspace,
    };
  }

  const task = await requireTaskReadForRouteVars(
    vars,
    taskId,
    tx,
    taskWorkspaceMappingInclude,
  );

  return {
    name: task.name,
    workspaceId: task.workspaceId,
    workspace: task.workspace,
  };
}

/**
 * Workspace-scoped job read: job must belong to the active workspace.
 * Pass the context from `requireWorkspaceContext` (workspace middleware).
 */
export async function requireJobRead(
  workspaceContext: WorkspaceContext,
  jobId: string,
  scope: NetworkScope,
  readerUserId?: string,
  legacyTx?: Prisma.TransactionClient,
): Promise<Job> {
  const { workspaceId } = workspaceContext;
  const sharedLayout = networkUsesSharedSchema();
  // The chat preview's legacy transaction must keep its Mainnet snapshot.
  // On the split layout it reads the scope's own table, so a Preprod turn's
  // settlement authorizes its Job inside that same transaction.
  if (legacyTx && sharedLayout) assertMainnetScope(scope);
  const networkDb = scope.networkDb;
  const jobDb = sharedLayout && legacyTx ? legacyTx : networkDb;

  const job =
    readerUserId && !sharedLayout
      ? (
          await (legacyTx ?? networkDb).$queryRaw<Job[]>`
            SELECT j.*
            FROM ${scope.networkTable("Job")} j
            LEFT JOIN ${sharedTable("task")} t ON t.id = j."taskId"
            WHERE j.id = ${jobId} AND j."workspaceId" = ${workspaceId}::uuid
            ${buildHumanJobParentVisibilitySql(readerUserId)}
          `
        )[0]
      : await jobDb.job.findFirst({
          where: {
            id: jobId,
            workspaceId,
            ...(readerUserId &&
              buildHumanJobParentVisibilityWhere(readerUserId)),
          },
        });

  if (!job) {
    throw notFound("Job not found");
  }

  return job;
}

// -----------------------------------------------------------------------------
// Job collaboration (delegated coworker must be assigned to the job's task)
// -----------------------------------------------------------------------------

/**
 * A delegated coworker may only act on a job whose task is assigned to that
 * coworker. Jobs have no direct coworker; the relationship is
 * `Job.taskId -> Task.assigneeId`. Jobs without a task, or whose task is
 * assigned to a different coworker, are denied.
 *
 * Used for job **writes** only. Job reads also allow same-vendor siblings via
 * {@link assertCoworkerCanReadJob}.
 *
 * @throws {forbidden} If the job is not attached to a task assigned to the coworker
 */
async function assertJobAssignedToCoworker(
  job: Job,
  coworkerId: string,
  tx: SharedDb = prisma,
): Promise<void> {
  if (job.taskId === null) {
    throw forbidden("You can only access jobs assigned to your coworker");
  }

  const task = await tx.task.findFirst({
    where: { id: job.taskId },
    select: { assigneeId: true },
  });

  if (task?.assigneeId !== coworkerId) {
    throw forbidden("You can only access jobs assigned to your coworker");
  }
}

async function assertCoworkerCanReadJob(
  coworker: CoworkerAuthenticationContext,
  job: Job,
  tx: Prisma.TransactionClient = prisma,
): Promise<void> {
  if (job.taskId === null) {
    throw forbidden("You can only access jobs assigned to your coworker");
  }

  await requireCoworkerTaskRead(coworker, job.taskId, job.workspaceId, tx);
}

async function assertSokoBotCanAccessJob(
  sokoBotId: string,
  ownerUserId: string,
  workspaceId: string,
  job: Job,
  tx: SharedDb = prisma,
): Promise<void> {
  if (job.taskId === null) {
    throw forbidden("You can only access jobs assigned to your Soko Bot");
  }

  await requireSokoBotTaskRead(
    sokoBotId,
    ownerUserId,
    job.taskId,
    workspaceId,
    tx,
  );
}

/**
 * Job read for a workspace-scoped user or a coworker with assignee / same-vendor sibling access.
 */
export async function requireJobReadForRouteVars(
  vars: EnvVariables["Variables"],
  jobId: string,
  scope: NetworkScope,
  tx: Prisma.TransactionClient = prisma,
): Promise<Job> {
  const { authContext, workspaceContext } = vars;

  if (isUserAuthContext(authContext)) {
    const userContext = requireUserContext(authContext);
    return await requireJobRead(
      requireWorkspaceContext(workspaceContext),
      jobId,
      scope,
      userContext.userId,
    );
  }

  if (isPersonalSokoBotAuthContext(authContext)) {
    const job = await scope.networkDb.job.findFirst({
      where: { id: jobId, workspaceId: authContext.workspaceId },
    });
    if (!job) {
      throw notFound("Job not found");
    }
    await assertSokoBotCanAccessJob(
      authContext.sokoBotId,
      authContext.userId,
      authContext.workspaceId,
      job,
      tx,
    );
    return job;
  }

  const coworker = requireCoworkerAuthContext(authContext);
  await requireCoworkerCapability(coworker.coworkerId, "tasks", tx);

  if (coworker.context) {
    const workspace = requireWorkspaceContext(workspaceContext);
    const job = await requireJobRead(workspace, jobId, scope);
    await assertCoworkerCanReadJob(coworker, job, tx);
    return job;
  }

  const job = await scope.networkDb.job.findFirst({
    where: { id: jobId },
  });
  if (!job) {
    throw notFound("Job not found");
  }

  await assertCoworkerCanReadJob(coworker, job, tx);
  return job;
}

export async function requireParentTaskNotParked(
  job: Pick<Job, "taskId">,
  scope: NetworkScope,
  sharedTx?: SharedDb,
): Promise<void> {
  if (job.taskId == null) {
    return;
  }

  const db = sharedTx ?? scope.sharedDb;
  const task = await db.task.findFirst({
    where: { id: job.taskId, archivedAt: null },
    select: { status: true },
  });

  if (!task) {
    throw notFound("Task not found");
  }

  requireTaskNotParked(task);
}

/**
 * Collaboration (write) access for a job: the authenticated user must own the
 * job and belong to its workspace, or hold the {@link WorkRight} on a job without an Owner; a delegated
 * coworker must have the tasks capability, act for the job's Owner, and be
 * assigned to the job's task.
 * Mirrors `requireTaskCollaboration` for jobs.
 *
 * @throws {forbidden} If the user may not change the job, a bare coworker is
 *   used, a delegated coworker is not assigned to the job's task, or the
 *   parent task is parked
 */
export async function requireJobCollaboration(
  authContext: AuthenticationContext,
  jobId: string,
  scope: NetworkScope,
  { right = "edit", sharedTx }: { right?: WorkRight; sharedTx?: SharedDb } = {},
): Promise<Job> {
  const sharedDb = sharedTx ?? scope.sharedDb;

  if (isUserAuthContext(authContext)) {
    const userContext = requireUserContext(authContext);
    const txNetworkDb = sharedTx ? sharedTxAsNetworkDb(scope, sharedTx) : null;
    const job =
      sharedTx && !txNetworkDb
        ? (
            await sharedTx.$queryRaw<Job[]>`
              SELECT *
              FROM ${scope.networkTable("Job")}
              WHERE "id" = ${jobId}
              LIMIT 1
            `
          )[0]
        : await (txNetworkDb ?? scope.networkDb).job.findFirst({
            where: { id: jobId },
          });
    if (
      !job ||
      isOwnedBySomeoneElse(job, userContext.userId) ||
      (job.ownerId !== null &&
        !(await isWorkspaceMemberForWorkspace(
          { workspaceId: job.workspaceId, userId: userContext.userId },
          sharedDb,
        )))
    ) {
      throw forbidden("You can only access your own jobs");
    }
    await requireRightOnWorkWithoutOwner(
      userContext.userId,
      job,
      right,
      sharedDb,
    );
    await requireParentTaskNotParked(job, scope, sharedDb);
    return job;
  }

  if (isPersonalSokoBotAuthContext(authContext)) {
    const txNetworkDb = sharedTx ? sharedTxAsNetworkDb(scope, sharedTx) : null;
    const job =
      sharedTx && !txNetworkDb
        ? (
            await sharedTx.$queryRaw<Job[]>`
              SELECT *
              FROM ${scope.networkTable("Job")}
              WHERE "id" = ${jobId}
                AND "workspaceId" = ${authContext.workspaceId}::uuid
              LIMIT 1
            `
          )[0]
        : await (txNetworkDb ?? scope.networkDb).job.findFirst({
            where: { id: jobId, workspaceId: authContext.workspaceId },
          });
    if (!job) {
      throw notFound("Job not found");
    }
    await assertSokoBotCanAccessJob(
      authContext.sokoBotId,
      authContext.userId,
      authContext.workspaceId,
      job,
      sharedDb,
    );
    await requireParentTaskNotParked(job, scope, sharedDb);
    return job;
  }

  const coworker = requireCoworkerAuthContext(authContext);
  if (coworker.context) {
    await requireCoworkerCapability(coworker.coworkerId, "tasks", sharedDb);

    const job = await requireJobOwnership(
      {
        source: "context",
        userId: coworker.context.userId,
        organizationId: coworker.context.organizationId,
      },
      jobId,
      scope,
      sharedTx,
    );

    await assertJobAssignedToCoworker(job, coworker.coworkerId, sharedDb);
    await requireParentTaskNotParked(job, scope, sharedDb);

    let billingWorkspaceId: string | undefined;
    let placementWorkspaceId = job.workspaceId;
    if (job.taskId) {
      const parentTask = await sharedDb.task.findUnique({
        where: { id: job.taskId },
        select: {
          ownerId: true,
          organizationId: true,
          workspaceId: true,
        },
      });
      if (parentTask) {
        placementWorkspaceId = parentTask.workspaceId;
        billingWorkspaceId = await resolveBillingWorkspaceId(
          {
            ownerId: parentTask.ownerId,
            organizationId: parentTask.organizationId,
            fallbackWorkspaceId: parentTask.workspaceId,
          },
          sharedDb,
        );
      }
    }
    await assertCoworkerGrantNotBlocked({
      authContext,
      workspaceId: placementWorkspaceId,
      billingWorkspaceId: billingWorkspaceId ?? job.workspaceId,
      network: scope.network,
      tx: sharedDb,
    });

    return job;
  }

  // Bare coworkers (no context headers) have no user/workspace context for jobs.
  throw forbidden(
    "Context headers (X-Context-User-Id) are required for this resource",
  );
}
