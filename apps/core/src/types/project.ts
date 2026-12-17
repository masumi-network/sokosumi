import type { Prisma } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import { forbidden } from "@/helpers/error";
import {
  buildCoworkerJobParentTaskSql,
  buildCoworkerJobParentTaskWhere,
  buildCoworkerTaskAccessSql,
  buildHumanJobParentVisibilitySql,
  buildHumanJobParentVisibilityWhere,
  buildHumanTaskVisibilitySql,
  buildHumanTaskVisibilityWhere,
} from "@/helpers/task-visibility";
import {
  buildCoworkerTaskListAccessFilter,
  hasGrantedWorkspaceAccess,
} from "@/helpers/vendor-grants";
import type {
  AuthenticationContext,
  CoworkerAuthenticationContext,
} from "@/middleware/auth";

export interface ProjectReaderVisibility {
  taskWhere: Prisma.TaskWhereInput;
  jobWhere: Prisma.JobWhereInput;
}

export interface ProjectReaderSqlVisibility {
  task: PrismaRaw.Sql;
  job: PrismaRaw.Sql;
  scopedJob: { join: PrismaRaw.Sql; predicate: PrismaRaw.Sql };
}

export interface ProjectReaderAccess {
  prismaWhere: ProjectReaderVisibility;
  sqlWhere: ProjectReaderSqlVisibility;
}

export function humanProjectReaderVisibility(
  readerUserId: string,
): ProjectReaderVisibility {
  return {
    taskWhere: buildHumanTaskVisibilityWhere(readerUserId),
    jobWhere: buildHumanJobParentVisibilityWhere(readerUserId),
  };
}

function humanProjectReaderSqlVisibility(
  readerUserId: string,
): ProjectReaderSqlVisibility {
  const task = buildHumanTaskVisibilitySql(readerUserId);
  return {
    task,
    job: PrismaRaw.sql`AND (j."taskId" IS NULL OR (TRUE ${task}))`,
    scopedJob: {
      join: PrismaRaw.empty,
      predicate: buildHumanJobParentVisibilitySql(readerUserId),
    },
  };
}

function coworkerProjectReaderVisibility(
  authContext: CoworkerAuthenticationContext,
  hasWorkspaceGrant: boolean,
): ProjectReaderVisibility {
  const allowVendorSiblings = !isRestrictedThirdPartyCoworker(authContext);
  return {
    taskWhere: buildCoworkerTaskListAccessFilter({
      coworkerId: authContext.coworkerId,
      vendorId: authContext.vendorId,
      hasWorkspaceGrant,
      allowVendorSiblings,
    }),
    jobWhere: buildCoworkerJobParentTaskWhere({
      coworkerId: authContext.coworkerId,
      vendorId: authContext.vendorId,
      allowVendorSiblings,
    }),
  };
}

function coworkerProjectReaderSqlVisibility(
  authContext: CoworkerAuthenticationContext,
  hasWorkspaceGrant: boolean,
): ProjectReaderSqlVisibility {
  const { coworkerId, vendorId } = authContext;
  const allowVendorSiblings: boolean =
    !isRestrictedThirdPartyCoworker(authContext);
  return {
    task: buildCoworkerTaskAccessSql({
      ...authContext,
      hasWorkspaceGrant,
      allowVendorSiblings,
    }),
    scopedJob: buildCoworkerJobParentTaskSql(
      coworkerId,
      allowVendorSiblings ? vendorId : undefined,
    ),
    // Same parent-task rule as buildCoworkerJobParentTaskWhere. A workspace
    // grant does not broaden the Job reader set.
    job: allowVendorSiblings
      ? PrismaRaw.sql`AND (
          t."assigneeId" = ${coworkerId}
          OR (t.visibility = 'PRIVATE' AND EXISTS (
            SELECT 1 FROM ${sharedTable("coworker")} c
            WHERE c.id = t."assigneeId" AND c."vendorId" = ${vendorId}::uuid
          ))
        )`
      : PrismaRaw.sql`AND t."assigneeId" = ${coworkerId}`,
  };
}

export async function resolveProjectReaderAccess(
  authContext: AuthenticationContext,
  workspaceId: string,
): Promise<ProjectReaderAccess> {
  if (
    authContext.actor === "user" ||
    (authContext.actor === "sokoBot" && authContext.scope === "personal")
  ) {
    return {
      prismaWhere: humanProjectReaderVisibility(authContext.userId),
      sqlWhere: humanProjectReaderSqlVisibility(authContext.userId),
    };
  }

  if (authContext.actor === "coworker") {
    const hasWorkspaceGrant = authContext.context
      ? await hasGrantedWorkspaceAccess({
          vendorId: authContext.vendorId,
          workspaceId,
        })
      : false;

    return {
      prismaWhere: coworkerProjectReaderVisibility(
        authContext,
        hasWorkspaceGrant,
      ),
      sqlWhere: coworkerProjectReaderSqlVisibility(
        authContext,
        hasWorkspaceGrant,
      ),
    };
  }

  throw forbidden("Unsupported actor for project visibility");
}

export function createProjectListCountsInclude(
  workspaceId: string,
  visibility: ProjectReaderVisibility,
  includeJobs: boolean,
) {
  return {
    _count: {
      select: {
        tasks: {
          where: {
            archivedAt: null,
            workspaceId,
            ...visibility.taskWhere,
          },
        },
        ...(includeJobs && {
          jobs: {
            where: {
              workspaceId,
              ...visibility.jobWhere,
            },
          },
        }),
      },
    },
  } satisfies Prisma.ProjectInclude;
}
