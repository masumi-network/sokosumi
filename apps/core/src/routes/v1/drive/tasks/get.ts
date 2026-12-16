import { createRoute, z } from "@hono/zod-openapi";
import {
  FileMetadataState,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
  Prisma,
} from "@sokosumi/database";

import {
  requireCoworkerCapability,
  requireTaskReadForRouteVars,
} from "@/helpers/access-control";
import { isRestrictedThirdPartyCoworker } from "@/helpers/coworker-credit-safety";
import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import {
  driveFileTypeFamily,
  driveFileTypeFamilyRank,
} from "@/helpers/drive-file-type-family";
import {
  driveActorProjectPageParams,
  driveActorTaskWhere,
} from "@/helpers/drive-task-actor-visibility";
import { buildDriveTaskFileWhere } from "@/helpers/drive-task-output-catalog";
import { fetchProjectTasksPage } from "@/helpers/drive-tasks-project-list";
import { resolveDriveTasksWorkspace } from "@/helpers/drive-tasks-workspace";
import { badRequest, forbidden, unprocessableEntity } from "@/helpers/error";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import {
  createPaginationMeta,
  parseCursorPagination,
} from "@/helpers/pagination";
import { ok } from "@/helpers/response";
import {
  buildCoworkerTaskListAccessFilter,
  hasGrantedWorkspaceAccess,
} from "@/helpers/vendor-grants";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import { isCoworkerAuthContext } from "@/middleware/auth";
import { driveFileScopeSchema } from "@/schemas/drive-file.schema";
import {
  type DriveListSort,
  driveListSortQueryFields,
  resolveDriveListSort,
} from "@/schemas/drive-list-sort.schema";
import {
  type DriveTasksListItem,
  driveTasksListSchema,
  driveTasksPaginationMetaSchema,
} from "@/schemas/drive-tasks.schema";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";

const DRIVE_TASK_FILE_WHERE = {
  status: "READY",
  origin: "TASK_OUTPUT",
  fileUrl: { not: null },
} as const;

/** Stable sort key when a row has no READY task-output files yet. */
const NO_DRIVE_TASK_FILE_SORT_EPOCH = new Date(0).toISOString();

const query = z
  .object({
    scope: driveFileScopeSchema.openapi({
      description:
        "Drive scope: 'me' for personal workspace, 'org' for organization workspace",
    }),
    organizationId: z
      .string()
      .optional()
      .openapi({
        param: { name: "organizationId", in: "query" },
        description: "Organization ID (required when scope=org)",
        example: "org_123",
      }),
    projectId: z
      .union([z.string().uuid(), z.literal("null")])
      .optional()
      .openapi({
        param: { name: "projectId", in: "query" },
        description:
          'Project ID to list tasks within. Use literal "null" for no-project tasks. Omit for project-level list.',
        example: "prj_abc123",
      }),
    taskId: z
      .string()
      .optional()
      .openapi({
        param: { name: "taskId", in: "query" },
        description:
          "Task ID to list files within. Omit for task-level or project-level list.",
        example: "tsk_xyz789",
      }),
    assigneeId: z
      .string()
      .optional()
      .openapi({
        param: { name: "assigneeId", in: "query" },
        description: "Filter tasks by assignee coworker ID",
        example: "cow_123",
      }),
    q: z
      .string()
      .optional()
      .openapi({
        param: { name: "q", in: "query" },
        description:
          "Search tasks and files by task name, task description, or file name (case-insensitive substring). Returns matching task-file rows.",
        example: "mockup",
      }),
    ...driveListSortQueryFields,
  })
  .extend(cursorPaginationQuerySchema.shape)
  .refine(
    (data) => {
      if (data.scope === "org" && !data.organizationId) {
        return false;
      }
      return true;
    },
    {
      message: "organizationId is required when scope=org",
      path: ["organizationId"],
    },
  );

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/",
    description: [
      "List Drive Tasks (virtual folder over READY TASK_OUTPUT TaskFiles). One level at a time:",
      "- No projectId, no taskId → project rows (+ no-project row when unscoped tasks have files)",
      "- projectId set, no taskId → task rows with output files",
      "- taskId set → TASK_OUTPUT TaskFile rows",
      "Omit sortBy/sortOrder for today's default: updatedAt descending with id tie-breakers.",
      "sortBy=name|date|type with sortOrder=asc|desc at every level.",
      "Date uses latest READY task-output activity for project/task rows and file updatedAt for files.",
      "Type is meaningful for file rows; at project/task levels type falls back to name.",
    ].join("\n"),
    tags: ["Drive"],
    request: {
      query,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        driveTasksListSchema,
        "Drive Tasks list retrieved",
        undefined,
        driveTasksPaginationMetaSchema,
      ),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

function taskFileOrderBy(
  sort: DriveListSort | null,
): Prisma.TaskFileOrderByWithRelationInput[] {
  if (!sort || sort.sortBy === "date") {
    const order = sort?.sortOrder ?? "desc";
    return [{ updatedAt: order }, { id: order }];
  }
  if (sort.sortBy === "name" || sort.sortBy === "type") {
    // Type for files is applied in-memory after fetch when needed; Prisma uses name+id.
    const order = sort.sortOrder;
    return [{ name: order }, { id: order }];
  }
  return [{ updatedAt: "desc" }, { id: "desc" }];
}

const MAX_TASK_FILES_FOR_TYPE_SORT = 10_000;

function sortTaskFilesInMemory<
  T extends {
    id: string;
    name: string;
    mimeType: string | null;
    updatedAt: Date;
  },
>(files: T[], sort: DriveListSort): T[] {
  const dir = sort.sortOrder === "asc" ? 1 : -1;
  return [...files].sort((a, b) => {
    if (sort.sortBy === "date") {
      const timeDiff = a.updatedAt.getTime() - b.updatedAt.getTime();
      if (timeDiff !== 0) {
        return timeDiff * dir;
      }
    } else if (sort.sortBy === "type") {
      const familyDiff =
        driveFileTypeFamilyRank(driveFileTypeFamily(a.name, a.mimeType)) -
        driveFileTypeFamilyRank(driveFileTypeFamily(b.name, b.mimeType));
      if (familyDiff !== 0) {
        return familyDiff * dir;
      }
      const byName = a.name.localeCompare(b.name);
      if (byName !== 0) {
        return byName * dir;
      }
    } else {
      const byName = a.name.localeCompare(b.name);
      if (byName !== 0) {
        return byName * dir;
      }
    }
    return a.id.localeCompare(b.id) * dir;
  });
}

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const queryParams = c.req.valid("query");
    const { scope, organizationId, projectId, taskId, assigneeId, q } =
      queryParams;
    const searchQuery = q?.trim();
    const { cursor, take } = parseCursorPagination(queryParams);
    const sort = resolveDriveListSort(queryParams, "date");

    if (isCoworkerAuthContext(authContext)) {
      await requireCoworkerCapability(authContext.coworkerId, "tasks");
      if (!authContext.context) {
        throw forbidden("Drive Tasks requires workspace context");
      }
    }

    const userContext = await requireAuthorizedUserContext(authContext);
    const workspaceContext = await resolveDriveTasksWorkspace({
      userContext,
      scope,
      organizationId,
    });
    c.set("workspaceContext", workspaceContext);
    const workspaceId = workspaceContext.workspaceId;

    const baseTaskWhere: Prisma.TaskWhereInput = {
      archivedAt: null,
      workspaceId,
      ...(assigneeId ? { assigneeId } : {}),
      files: {
        some: DRIVE_TASK_FILE_WHERE,
      },
      ...driveActorTaskWhere(authContext, userContext.userId),
    };

    let coworkerAccess:
      | {
          coworkerId: string;
          vendorId: string;
          hasWorkspaceGrant: boolean;
          allowVendorSiblings: boolean;
        }
      | undefined;

    if (isCoworkerAuthContext(authContext) && authContext.context) {
      const hasWorkspaceGrant = await hasGrantedWorkspaceAccess({
        vendorId: authContext.vendorId,
        workspaceId,
      });

      let requestNetwork: "mainnet" | "preprod" | undefined;
      try {
        requestNetwork = c.var.networkScope?.network;
      } catch {
        requestNetwork = "preprod";
      }
      const allowVendorSiblings = !isRestrictedThirdPartyCoworker(
        authContext,
        requestNetwork,
      );

      coworkerAccess = {
        coworkerId: authContext.coworkerId,
        vendorId: authContext.vendorId,
        hasWorkspaceGrant,
        allowVendorSiblings,
      };

      const listAccessFilter = buildCoworkerTaskListAccessFilter({
        coworkerId: authContext.coworkerId,
        vendorId: authContext.vendorId,
        hasWorkspaceGrant,
        allowVendorSiblings,
      });

      baseTaskWhere.AND = [listAccessFilter];
    }

    if (searchQuery) {
      const taskFileWhere = await buildDriveTaskFileWhere({
        baseTaskWhere,
        searchQuery,
        rawReaderCoworkerId: isCoworkerAuthContext(authContext)
          ? authContext.coworkerId
          : null,
      });

      if (cursor) {
        const cursorFile = await prisma.taskFile.findFirst({
          where: {
            id: cursor,
            ...taskFileWhere,
          },
          select: { id: true },
        });
        if (!cursorFile) {
          throw badRequest("Invalid pagination cursor");
        }
      }

      const useInMemoryTypeSort = sort?.sortBy === "type";
      const takePlusOne = take + 1;

      if (useInMemoryTypeSort) {
        const totalCount = await prisma.taskFile.count({
          where: taskFileWhere,
        });
        if (totalCount > MAX_TASK_FILES_FOR_TYPE_SORT) {
          throw unprocessableEntity(
            "Too many task files match this query for type sorting. Narrow your search or omit sortBy=type.",
          );
        }

        const matchingFiles = await prisma.taskFile.findMany({
          where: taskFileWhere,
          take: MAX_TASK_FILES_FOR_TYPE_SORT,
          orderBy: [{ name: "asc" }, { id: "asc" }],
          include: {
            task: {
              select: {
                id: true,
                name: true,
                projectId: true,
                project: {
                  select: {
                    name: true,
                  },
                },
              },
            },
          },
        });

        const sorted = sortTaskFilesInMemory(matchingFiles, sort);
        let startIndex = 0;
        if (cursor) {
          const cursorIndex = sorted.findIndex((file) => file.id === cursor);
          if (cursorIndex < 0) {
            throw badRequest("Invalid pagination cursor");
          }
          startIndex = cursorIndex + 1;
        }
        const pagedFiles = sorted.slice(startIndex, startIndex + take);
        const hasMore = startIndex + take < sorted.length;

        const items: DriveTasksListItem[] = pagedFiles
          .map((file) => {
            if (!file.fileUrl) {
              return null;
            }

            return {
              type: "task-file" as const,
              id: file.id,
              name: file.name,
              fileUrl: file.fileUrl,
              size: file.size ? Number(file.size) : null,
              mimeType: file.mimeType,
              updatedAt: file.updatedAt.toISOString(),
              taskId: file.task.id,
              taskName: file.task.name,
              projectId: file.task.projectId,
              projectName: file.task.project?.name ?? null,
            };
          })
          .filter(
            (
              item,
            ): item is {
              type: "task-file";
              id: string;
              name: string;
              fileUrl: string;
              size: number | null;
              mimeType: string | null;
              updatedAt: string;
              taskId: string;
              taskName: string;
              projectId: string | null;
              projectName: string | null;
            } => item !== null,
          );

        const paginationMeta = createPaginationMeta(
          pagedFiles,
          totalCount,
          take,
          hasMore,
          cursor,
        );
        return ok(c, driveTasksListSchema.parse(items), paginationMeta);
      }

      const [matchingFiles, totalCount] = await Promise.all([
        prisma.taskFile.findMany({
          where: taskFileWhere,
          orderBy: taskFileOrderBy(sort),
          take: takePlusOne,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          include: {
            task: {
              select: {
                id: true,
                name: true,
                projectId: true,
                project: {
                  select: {
                    name: true,
                  },
                },
              },
            },
          },
        }),
        prisma.taskFile.count({ where: taskFileWhere }),
      ]);

      const hasMore = matchingFiles.length === takePlusOne;
      const pagedFiles = matchingFiles.slice(0, take);

      const items: DriveTasksListItem[] = pagedFiles
        .map((file) => {
          if (!file.fileUrl) {
            return null;
          }

          return {
            type: "task-file" as const,
            id: file.id,
            name: file.name,
            fileUrl: file.fileUrl,
            size: file.size ? Number(file.size) : null,
            mimeType: file.mimeType,
            updatedAt: file.updatedAt.toISOString(),
            taskId: file.task.id,
            taskName: file.task.name,
            projectId: file.task.projectId,
            projectName: file.task.project?.name ?? null,
          };
        })
        .filter(
          (
            item,
          ): item is {
            type: "task-file";
            id: string;
            name: string;
            fileUrl: string;
            size: number | null;
            mimeType: string | null;
            updatedAt: string;
            taskId: string;
            taskName: string;
            projectId: string | null;
            projectName: string | null;
          } => item !== null,
        );

      const paginationMeta = createPaginationMeta(
        pagedFiles,
        totalCount,
        take,
        hasMore,
        cursor,
      );
      return ok(c, driveTasksListSchema.parse(items), paginationMeta);
    }

    if (taskId) {
      const task = await requireTaskReadForRouteVars(c.var, taskId);

      const taskFileWhere = {
        taskId,
        ...DRIVE_TASK_FILE_WHERE,
      };

      if (cursor) {
        const cursorFile = await prisma.taskFile.findFirst({
          where: {
            id: cursor,
            ...taskFileWhere,
          },
          select: { id: true },
        });
        if (!cursorFile) {
          throw badRequest("Invalid pagination cursor");
        }
      }

      const selectedTask =
        task?.id && task?.name ? { id: task.id, name: task.name } : null;
      const selectedProjectPromise = task?.projectId
        ? prisma.project.findFirst({
            where: { id: task.projectId },
            select: { id: true, name: true },
          })
        : Promise.resolve(null);

      const useInMemoryTypeSort = sort?.sortBy === "type";
      const takePlusOne = take + 1;

      if (useInMemoryTypeSort) {
        const taskFileCount = await prisma.taskFile.count({
          where: taskFileWhere,
        });
        if (taskFileCount > MAX_TASK_FILES_FOR_TYPE_SORT) {
          throw unprocessableEntity(
            "Too many task files match this query for type sorting. Narrow your search or omit sortBy=type.",
          );
        }

        const [taskFiles, selectedProjectRow] = await Promise.all([
          prisma.taskFile.findMany({
            where: taskFileWhere,
            take: MAX_TASK_FILES_FOR_TYPE_SORT,
            orderBy: [{ name: "asc" }, { id: "asc" }],
          }),
          selectedProjectPromise,
        ]);

        const sorted = sortTaskFilesInMemory(taskFiles, sort);
        let startIndex = 0;
        if (cursor) {
          const cursorIndex = sorted.findIndex((file) => file.id === cursor);
          if (cursorIndex < 0) {
            throw badRequest("Invalid pagination cursor");
          }
          startIndex = cursorIndex + 1;
        }
        const pagedFiles = sorted.slice(startIndex, startIndex + take);
        const hasMore = startIndex + take < sorted.length;

        const items: DriveTasksListItem[] = pagedFiles
          .map((file) => {
            if (!file.fileUrl) return null;
            return {
              type: "task-file" as const,
              id: file.id,
              name: file.name,
              fileUrl: file.fileUrl,
              size: file.size ? Number(file.size) : null,
              mimeType: file.mimeType,
              updatedAt: file.updatedAt.toISOString(),
            };
          })
          .filter(
            (
              item,
            ): item is {
              type: "task-file";
              id: string;
              name: string;
              fileUrl: string;
              size: number | null;
              mimeType: string | null;
              updatedAt: string;
            } => item !== null,
          );

        const paginationMeta = driveTasksPaginationMetaSchema.parse({
          ...createPaginationMeta(
            pagedFiles,
            taskFileCount,
            take,
            hasMore,
            cursor,
          ),
          selectedProject: selectedProjectRow
            ? { id: selectedProjectRow.id, name: selectedProjectRow.name }
            : null,
          selectedTask,
        });
        return ok(c, driveTasksListSchema.parse(items), paginationMeta);
      }

      const [taskFiles, taskFileCount, selectedProjectRow] = await Promise.all([
        prisma.taskFile.findMany({
          where: taskFileWhere,
          take: takePlusOne,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          orderBy: taskFileOrderBy(sort),
        }),
        prisma.taskFile.count({
          where: taskFileWhere,
        }),
        selectedProjectPromise,
      ]);

      const hasMore = taskFiles.length === takePlusOne;
      const pagedFiles = taskFiles.slice(0, take);

      const items: DriveTasksListItem[] = pagedFiles
        .map((file) => {
          if (!file.fileUrl) return null;
          return {
            type: "task-file" as const,
            id: file.id,
            name: file.name,
            fileUrl: file.fileUrl,
            size: file.size ? Number(file.size) : null,
            mimeType: file.mimeType,
            updatedAt: file.updatedAt.toISOString(),
          };
        })
        .filter(
          (
            item,
          ): item is {
            type: "task-file";
            id: string;
            name: string;
            fileUrl: string;
            size: number | null;
            mimeType: string | null;
            updatedAt: string;
          } => item !== null,
        );

      const paginationMeta = driveTasksPaginationMetaSchema.parse({
        ...createPaginationMeta(
          pagedFiles,
          taskFileCount,
          take,
          hasMore,
          cursor,
        ),
        selectedProject: selectedProjectRow
          ? { id: selectedProjectRow.id, name: selectedProjectRow.name }
          : null,
        selectedTask,
      });
      return ok(c, driveTasksListSchema.parse(items), paginationMeta);
    }

    if (projectId !== undefined) {
      const pageResult = await fetchProjectTasksPage({
        workspaceId,
        projectId: projectId === "null" ? null : projectId,
        ...(assigneeId ? { assigneeId } : {}),
        ...driveActorProjectPageParams(authContext, userContext.userId),
        ...(coworkerAccess ? { coworkerAccess } : {}),
        ...(cursor ? { cursor } : {}),
        take,
        sort,
      });

      if (!pageResult.ok) {
        throw badRequest("Invalid pagination cursor");
      }

      const selectedProjectRow =
        projectId !== "null"
          ? await prisma.project.findFirst({
              where: {
                id: projectId,
                ...(pageResult.totalCount > 0 ? {} : { workspaceId }),
              },
              select: { id: true, name: true },
            })
          : null;

      const hasMore = pageResult.rows.length === take + 1;
      const pagedTasks = pageResult.rows.slice(0, take);

      const items: DriveTasksListItem[] = pagedTasks.map((task) => ({
        type: "task",
        id: task.id,
        name: task.name,
        latestFileUpdatedAt: task.latestFileUpdatedAt.toISOString(),
      }));

      const paginationMeta = driveTasksPaginationMetaSchema.parse({
        ...createPaginationMeta(
          pagedTasks,
          pageResult.totalCount,
          take,
          hasMore,
          cursor,
        ),
        selectedProject: selectedProjectRow
          ? { id: selectedProjectRow.id, name: selectedProjectRow.name }
          : null,
      });
      return ok(c, driveTasksListSchema.parse(items), paginationMeta);
    }

    // Key project rows by tasks in the Drive workspace, not by Project.workspaceId
    // (transferred tasks may have Task.workspaceId !== Project.workspaceId)

    const [projectIdGroups, linkedProjectFiles] = await Promise.all([
      prisma.task.groupBy({
        by: ["projectId"],
        where: {
          ...baseTaskWhere,
          projectId: { not: null },
        },
      }),
      !assigneeId && !isCoworkerAuthContext(authContext)
        ? prisma.fileProjectLink.findMany({
            where: {
              state: FileMetadataState.CONFIRMED,
              resource: {
                workspaceId,
                sourceKind: FileSourceKind.DRIVE_UPLOAD,
                sourceScope:
                  scope === "me"
                    ? FileSourceScope.USER
                    : FileSourceScope.ORGANIZATION,
                ...(scope === "me"
                  ? { ownerUserId: userContext.userId }
                  : { ownerOrganizationId: organizationId }),
                lifecycle: FileResourceLifecycle.ACTIVE,
                tombstonedAt: null,
              },
            },
            select: {
              projectId: true,
              resource: { select: { updatedAt: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const linkedLatestByProject = new Map<string, number>();
    for (const link of linkedProjectFiles) {
      const updatedMs = link.resource.updatedAt.getTime();
      const prev = linkedLatestByProject.get(link.projectId) ?? 0;
      if (updatedMs > prev) {
        linkedLatestByProject.set(link.projectId, updatedMs);
      }
    }

    const projectIdSet = new Set<string>(
      projectIdGroups
        .map((group) => group.projectId)
        .filter((id): id is string => id !== null),
    );
    for (const linkedProjectId of linkedLatestByProject.keys()) {
      projectIdSet.add(linkedProjectId);
    }
    const projectIds = [...projectIdSet];

    const MAX_PROJECTS_FOR_SORT = 10000;
    const [allProjects, noProjectTasksCount] = await Promise.all([
      projectIds.length > 0
        ? prisma.project.findMany({
            where: {
              id: { in: projectIds },
            },
            take: MAX_PROJECTS_FOR_SORT,
            include: {
              tasks: {
                where: baseTaskWhere,
                include: {
                  files: {
                    where: DRIVE_TASK_FILE_WHERE,
                    orderBy: { updatedAt: "desc" },
                    take: 1,
                  },
                },
              },
            },
          })
        : Promise.resolve([]),
      prisma.task.count({
        where: {
          ...baseTaskWhere,
          projectId: null,
        },
      }),
    ]);

    const projectMap = new Map(allProjects.map((p) => [p.id, p]));

    // Emit project rows for all projectIds, using fallback for missing projects
    const projectsToEmit = projectIds.map((id) => {
      const project = projectMap.get(id);
      return {
        id,
        name: project?.name ?? `[Project ${id.slice(0, 8)}]`,
        tasks: project?.tasks ?? [],
      };
    });

    interface SortableItem {
      type: "project" | "no-project";
      id: string;
      name?: string;
      latestFileUpdatedAt: string;
      latestFileTime: number;
    }

    const sortableItems: SortableItem[] = projectsToEmit.map((project) => {
      let latestTime = linkedLatestByProject.get(project.id) ?? 0;
      for (const task of project.tasks) {
        const fileTime = task.files[0]?.updatedAt.getTime() ?? 0;
        latestTime = Math.max(latestTime, fileTime);
      }

      const latestFileUpdatedAt =
        latestTime > 0
          ? new Date(latestTime).toISOString()
          : NO_DRIVE_TASK_FILE_SORT_EPOCH;

      return {
        type: "project" as const,
        id: project.id,
        name: project.name,
        latestFileUpdatedAt,
        latestFileTime: latestTime,
      };
    });

    if (noProjectTasksCount > 0) {
      const latestNoProjectFile = await prisma.taskFile.findFirst({
        where: {
          task: {
            ...baseTaskWhere,
            projectId: null,
          },
          ...DRIVE_TASK_FILE_WHERE,
        },
        orderBy: { updatedAt: "desc" },
        select: { updatedAt: true },
      });

      const fileTime = latestNoProjectFile?.updatedAt.getTime() ?? 0;

      const latestFileUpdatedAt =
        fileTime > 0
          ? new Date(fileTime).toISOString()
          : NO_DRIVE_TASK_FILE_SORT_EPOCH;

      sortableItems.push({
        type: "no-project",
        id: "null",
        latestFileUpdatedAt,
        latestFileTime: fileTime,
      });
    }

    sortableItems.sort((a, b) => {
      const effectiveSort = sort ?? {
        sortBy: "date" as const,
        sortOrder: "desc" as const,
      };
      // type falls back to name at project level
      const key =
        effectiveSort.sortBy === "type" ? "name" : effectiveSort.sortBy;
      const dir = effectiveSort.sortOrder === "asc" ? 1 : -1;

      if (key === "name") {
        const leftName = a.name ?? "";
        const rightName = b.name ?? "";
        const byName = leftName.localeCompare(rightName);
        if (byName !== 0) {
          return byName * dir;
        }
      } else {
        if (b.latestFileTime !== a.latestFileTime) {
          return (a.latestFileTime - b.latestFileTime) * dir;
        }
      }
      return a.id.localeCompare(b.id) * dir;
    });

    let startIndex = 0;
    if (cursor) {
      const cursorIndex = sortableItems.findIndex((item) => item.id === cursor);
      if (cursorIndex < 0) {
        throw badRequest("Invalid pagination cursor");
      }
      startIndex = cursorIndex + 1;
    }

    const pagedItems = sortableItems.slice(startIndex, startIndex + take);
    const hasMore = startIndex + take < sortableItems.length;

    const items: DriveTasksListItem[] = pagedItems.map((item) => {
      if (item.type === "project") {
        return {
          type: "project",
          id: item.id,
          name: item.name!,
          latestFileUpdatedAt: item.latestFileUpdatedAt,
        };
      } else {
        return {
          type: "no-project",
          id: "null",
          latestFileUpdatedAt: item.latestFileUpdatedAt,
        };
      }
    });

    const totalCount = sortableItems.length;
    const paginationMeta = createPaginationMeta(
      pagedItems,
      totalCount,
      take,
      hasMore,
      cursor,
    );
    return ok(c, driveTasksListSchema.parse(items), paginationMeta);
  });
}
