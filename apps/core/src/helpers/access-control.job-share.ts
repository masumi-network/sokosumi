import type { Job, Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";

import {
  createNetworkScope,
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { EnvVariables } from "@/lib/hono";
import { isUserAuthContext, requireUserContext } from "@/middleware/auth";

import {
  requireJobCollaboration,
  requireParentTaskNotParked,
} from "./access-control";
import { isWorkspaceMemberForWorkspace } from "./coworker-grant-workspace";
import { notFound } from "./error";
import {
  buildHumanJobParentVisibilitySql,
  buildHumanParentTaskVisibilityWhere,
} from "./task-visibility";

async function findHumanShareableJobOnSplitLayout(
  tx: Prisma.TransactionClient,
  scope: NetworkScope,
  jobId: string,
  userId: string,
  workspaceId: string | null,
): Promise<Job | null> {
  const workspaceMatch = workspaceId
    ? PrismaRaw.sql`OR j."workspaceId" = ${workspaceId}::uuid`
    : PrismaRaw.empty;
  const [job] = await tx.$queryRaw<Job[]>`
    SELECT j.*
    FROM ${scope.networkTable("Job")} j
    LEFT JOIN ${sharedTable("task")} t ON t.id = j."taskId"
    WHERE j.id = ${jobId}
      AND (j."ownerId" = ${userId} ${workspaceMatch})
      ${buildHumanJobParentVisibilitySql(userId)}
    LIMIT 1
  `;
  return job ?? null;
}

function findHumanShareableJobOnSharedLayout(
  tx: Prisma.TransactionClient,
  jobId: string,
  userId: string,
  workspaceId: string | null,
): Promise<Job | null> {
  return tx.job.findFirst({
    where: {
      id: jobId,
      AND: [
        {
          OR: [{ ownerId: userId }, ...(workspaceId ? [{ workspaceId }] : [])],
        },
        {
          OR: [
            { taskId: null },
            { task: { is: buildHumanParentTaskVisibilityWhere(userId) } },
          ],
        },
      ],
    },
  });
}

/**
 * Public-share write access for a job: create, update, or revoke the share.
 *
 * A human caller qualifies as the job owner while they belong to the job's
 * workspace, or as a member acting in that workspace (SOK-1030). The workspace
 * half is what widens sharing beyond the owner, so an organization workspace admits every member of that organization
 * while a personal workspace admits only its owner.
 *
 * Jobs whose parent Task is private follow SOK-1046: only the private Task's
 * human reader (owner) can reach the job for share revoke. Public share
 * create is rejected by PUT /jobs/{id}/share.
 *
 * `workspaceContext` is not client-controlled. It comes from the session's
 * active organization, or, when the session carries none, from an
 * `X-Organization-Slug` header. `organizationContextMiddleware` confirms the
 * caller's current `Member` row on both paths, so a caller can neither name an
 * organization they do not belong to nor keep one they were removed from.
 *
 * Ownership stays in the predicate because API key and OAuth callers carry no
 * active organization (`organizationId: null` in their auth context), so their
 * workspace resolves to the personal one. Dropping ownership would stop them
 * sharing their own organization jobs.
 *
 * Deliberately separate from {@link requireJobCollaboration}, which also guards
 * refund, workspace move, metadata patch, and input submission. Widening that
 * helper would widen those routes too.
 *
 * Soko Bot and coworker contexts keep their existing collaboration rules
 * unchanged; this only widens human access.
 *
 * @throws {notFound} If the caller neither owns the job nor shares its
 *   workspace, or if the job's parent task is missing, archived, or private
 *   to another member
 * @throws {forbidden} If the parent task is parked, or the agent context is not
 *   permitted to act on the job
 */
export async function requireJobShareCollaboration(
  vars: EnvVariables["Variables"],
  jobId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<Job> {
  const { authContext, workspaceContext } = vars;
  // shortcut: Mainnet Job shares stay in shared and Preprod Job shares stay refused until ticket 33 moves Job shares to a Network table.
  const mainnet = createNetworkScope("mainnet");

  if (!isUserAuthContext(authContext)) {
    return await requireJobCollaboration(authContext, jobId, mainnet, {
      sharedTx: tx === prisma ? undefined : tx,
    });
  }

  const userContext = requireUserContext(authContext);
  const job = networkUsesSharedSchema()
    ? await findHumanShareableJobOnSharedLayout(
        tx,
        jobId,
        userContext.userId,
        workspaceContext?.workspaceId ?? null,
      )
    : await findHumanShareableJobOnSplitLayout(
        tx,
        mainnet,
        jobId,
        userContext.userId,
        workspaceContext?.workspaceId ?? null,
      );

  if (
    !job ||
    // The active workspace is already confirmed; an Owner acting from another
    // one must still belong to the job's.
    (job.workspaceId !== workspaceContext?.workspaceId &&
      !(await isWorkspaceMemberForWorkspace(
        { workspaceId: job.workspaceId, userId: userContext.userId },
        tx,
      )))
  ) {
    throw notFound("Job not found");
  }

  await requireParentTaskNotParked(job, mainnet, tx);

  return job;
}
