import { createRoute, z } from "@hono/zod-openapi";
import { HistoryKind } from "@sokosumi/database";

import { badRequest } from "@/helpers/error";
import {
  buildHistoryWhere,
  loadAgentPreviewsByIds,
  loadComputedJobStatusByEntityId,
  loadPerHistoryRowNetwork,
  loadUserPreviewsByIds,
  mapHistoryRow,
} from "@/helpers/history";
import { requestJobScope } from "@/helpers/job-projection";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import {
  createPaginationMeta,
  parseCursorPagination,
} from "@/helpers/pagination";
import {
  deduplicateQueryValues,
  preprocessMultiValueQueryInput,
} from "@/helpers/query-params";
import { ok } from "@/helpers/response";
import { networkUsesSharedSchema } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireOwnerUserContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  historyListResponseExample,
  historyListSchema,
} from "@/schemas/history.schema";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";

const historyScopeQuerySchema = z
  .enum(["workspace", "owned"])
  .default("owned")
  .openapi({
    param: { name: "scope", in: "query" },
    description: "Workspace visibility scope for task and job rows.",
    example: "workspace",
  });

const historySearchQuerySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .optional()
  .openapi({
    param: { name: "q", in: "query" },
    description: "Case-insensitive search across history title and description",
    example: "onboarding",
  });

const historyTypesQuerySchema = z
  .preprocess(
    preprocessMultiValueQueryInput,
    z
      .array(z.enum(["task", "job", "image"]))
      .min(1)
      .optional()
      .transform(deduplicateQueryValues),
  )
  .openapi({
    param: { name: "types", in: "query" },
    description:
      "Comma-separated history kinds to include: task, job, image. `image` is one generated image studio version per row.",
    example: "task,job,image",
  });

const historyStatusQuerySchema = z
  .preprocess(
    preprocessMultiValueQueryInput,
    z
      .array(z.string().trim().min(1))
      .min(1)
      .optional()
      .transform(deduplicateQueryValues),
  )
  .openapi({
    param: { name: "status", in: "query" },
    description:
      "Comma-separated status filters. Use `archived` for archived tasks. Task statuses apply to tasks. Job statuses are resolved from computed job state. When `active` is the only filter, non-archived task, job and image rows match. Image rows have no status of their own, so a filter naming task or job states excludes them.",
    example: "READY,completed",
  });

const projectIdQuerySchema = z
  .union([z.string().uuid(), z.literal("null")])
  .optional()
  .openapi({
    param: { name: "projectId", in: "query" },
    description:
      "Filter task and job history rows by project ID. Use 'null' for unassigned rows.",
    example: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  });

const query = z
  .object({
    projectId: projectIdQuerySchema,
    q: historySearchQuerySchema,
    scope: historyScopeQuerySchema,
    status: historyStatusQuerySchema,
    types: historyTypesQuerySchema,
  })
  .extend(cursorPaginationQuerySchema.shape);

const historyKindByQueryType = {
  task: HistoryKind.TASK,
  job: HistoryKind.JOB,
  image: HistoryKind.IMAGE,
} as const;

const allHistoryKinds = [HistoryKind.TASK, HistoryKind.JOB, HistoryKind.IMAGE];

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "get",
    path: "/",
    description: "List history feed items from the precomputed history table",
    tags: ["History"],
    request: {
      query,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        historyListSchema,
        "Retrieve history feed items",
        historyListResponseExample,
      ),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      500: jsonErrorResponse("Internal Server Error"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const userContext = requireOwnerUserContext(c.var.authContext);
    const workspaceContext = requireWorkspaceContext(c.var.workspaceContext);
    const queryParams = c.req.valid("query");
    const { cursor, take } = parseCursorPagination(queryParams);
    const types =
      queryParams.types?.map((type) => historyKindByQueryType[type]) ??
      allHistoryKinds;
    const projectId =
      queryParams.projectId === "null" ? null : queryParams.projectId;
    // Today's layout keeps one read through the shared client; on the split
    // layout each row's Job and Agent are read from the Network the row is
    // tagged with.
    const jobScope = networkUsesSharedSchema()
      ? undefined
      : requestJobScope(c.var.networkScope);
    const where = await buildHistoryWhere(
      {
        projectId,
        q: queryParams.q,
        scope: queryParams.scope,
        statuses: queryParams.status,
        types,
        userContext,
        workspaceContext,
        jobScope,
      },
      prisma,
    );
    const takePlusOne = take + 1;
    const cursorHistoryId = cursor
      ? (
          await prisma.history.findFirst({
            where: { AND: [where, { entityId: cursor }] },
            select: { id: true },
            orderBy: [{ sortAt: "desc" }, { id: "desc" }],
          })
        )?.id
      : undefined;

    if (cursor && !cursorHistoryId) {
      throw badRequest("Invalid pagination cursor");
    }

    const [rows, count] = await prisma.$transaction([
      prisma.history.findMany({
        where,
        take: takePlusOne,
        ...(cursorHistoryId
          ? { cursor: { id: cursorHistoryId }, skip: 1 }
          : {}),
        orderBy: [{ sortAt: "desc" }, { id: "desc" }],
      }),
      prisma.history.count({ where }),
    ]);

    const hasMore = rows.length === takePlusOne;
    const pagedRows = rows.slice(0, take);
    const jobRows = pagedRows.filter((row) => row.kind === HistoryKind.JOB);
    const jobEntityIds = jobRows.map((row) => row.entityId);
    const agentIdsOf = (rows: typeof jobRows) => [
      ...new Set(
        rows
          .map((row) => row.agentId)
          .filter((agentId): agentId is string => agentId != null),
      ),
    ];
    const jobAgentIds = agentIdsOf(jobRows);
    const userIds = [
      ...new Set(
        pagedRows
          .map((row) => row.userId)
          .filter((userId): userId is string => userId != null),
      ),
    ];
    const [jobStatusOf, agentPreviewOf, userPreviewById] = await Promise.all([
      jobScope === undefined
        ? loadComputedJobStatusByEntityId(jobEntityIds, prisma).then(
            (statuses) => () => statuses,
          )
        : loadPerHistoryRowNetwork(jobRows, jobScope, (rows, db) =>
            loadComputedJobStatusByEntityId(
              rows.map((row) => row.entityId),
              db,
            ),
          ),
      jobScope === undefined
        ? loadAgentPreviewsByIds(jobAgentIds, prisma).then(
            (previews) => () => previews,
          )
        : loadPerHistoryRowNetwork(jobRows, jobScope, (rows, db) =>
            loadAgentPreviewsByIds(agentIdsOf(rows), db),
          ),
      loadUserPreviewsByIds(userIds, prisma),
    ]);
    const historyItems = pagedRows.map((row) =>
      mapHistoryRow(row, {
        jobStatusByEntityId: jobStatusOf(row),
        agentPreviewById: agentPreviewOf(row),
        userPreviewById,
      }),
    );
    const paginationMeta = createPaginationMeta(
      historyItems,
      count,
      take,
      hasMore,
      cursor,
    );

    return ok(c, historyListSchema.parse(historyItems), paginationMeta);
  });
}
