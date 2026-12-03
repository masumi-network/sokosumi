import { createRoute, z } from "@hono/zod-openapi";
import { type Prisma, TaskStatus } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";

import { requireCoworkerCapability } from "@/helpers/access-control";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import {
  createPaginationMeta,
  parseCursorPagination,
} from "@/helpers/pagination";
import { ok } from "@/helpers/response";
import { mapTaskEvent } from "@/helpers/task";
import {
  taskEventReadInclude,
  withTaskEventTransactions,
} from "@/helpers/task-event-transactions";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireCoworkerAuthContext } from "@/middleware/auth";
import {
  cursorPaginationMetaSchema,
  cursorPaginationQuerySchema,
} from "@/schemas/pagination.schema";
import { taskEventSchema } from "@/schemas/task.schema";
import { taskEventApiInclude } from "@/types/task";

const paginationMetaSchema = cursorPaginationMetaSchema
  .omit({ total: true })
  .extend({
    total: cursorPaginationMetaSchema.shape.total.nullable().openapi({
      description: "Total number of items, or null when includeTotal is false",
    }),
  });

const route = createRoute({
  method: "get",
  path: "/me/events",
  description: "List task events for the current coworker (paginated)",
  tags: ["Coworkers"],
  request: {
    query: cursorPaginationQuerySchema.extend({
      includeTotal: z.enum(["true", "false"]).optional().openapi({
        description:
          "Include the exact event count (default true). Set to false for polling with nextCursor.",
      }),
    }),
  },
  responses: {
    200: jsonPaginatedSuccessResponse(
      z.array(taskEventSchema),
      "Retrieve current coworker task events",
      {
        data: [
          {
            id: "evt_123",
            taskId: "tsk_123",
            createdAt: "2025-01-01T00:00:00.000Z",
            updatedAt: "2025-01-01T00:00:00.000Z",
            userId: "user_123",
            coworkerId: "cow_123",
            comment: "Looks good.",
            authenticationUrl: null,
            channel: "SOKOSUMI",
            origin: "SOKOSUMI",
            status: "RUNNING",
          },
        ],
        meta: {
          timestamp: "2025-01-02T12:00:00.000Z",
          requestId: "550e8400-e29b-41d4-a716-446655440000",
          pagination: {
            cursor: null,
            limit: 20,
            total: 200,
            nextCursor: "evt_124",
          },
        },
      },
      paginationMetaSchema,
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    500: jsonErrorResponse("Internal Server Error"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const authContext = requireCoworkerAuthContext(c.var.authContext);
    await requireCoworkerCapability(authContext.coworkerId, "tasks");
    const queryParams = c.req.valid("query");

    const { cursor, take } = parseCursorPagination(queryParams);
    const takePlusOne = take + 1;

    const where = {
      task: {
        assigneeId: authContext.coworkerId,
        status: { not: TaskStatus.DRAFT },
      },
    };

    const eventArgs = {
      orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
      include: taskEventReadInclude(taskEventApiInclude),
    };
    async function readPageWithTotal<T>(
      pageQuery: Prisma.PrismaPromise<T>,
    ): Promise<[T, number | null]> {
      if (queryParams.includeTotal === "false") return [await pageQuery, null];
      return prisma.$transaction([
        pageQuery,
        prisma.taskEvent.count({ where }),
      ]);
    }

    async function readCursorPage(anchorId: string) {
      const eventTable = sharedTable("taskEvent");
      const [page, total] = await readPageWithTotal(
        prisma.$queryRaw<{ id: string }[]>`
          SELECT e.id
          FROM ${eventTable} e
          JOIN ${sharedTable("task")} t ON t.id = e."taskId"
          WHERE t."assigneeId" = ${authContext.coworkerId}
            AND t.status <> ${TaskStatus.DRAFT}::${sharedType("TaskStatus")}
            AND (e."createdAt", e.id) >= (
              SELECT anchor."createdAt", anchor.id
              FROM ${eventTable} anchor
              WHERE anchor.id = ${anchorId}
            )
          ORDER BY e."createdAt" ASC, e.id ASC
          LIMIT ${takePlusOne} OFFSET 1
        `,
      );
      // Prisma skips the first eligible row at or after the anchor, even when
      // the anchor's Task has moved out of the Coworker's assigned work.
      const hydrated = page.length
        ? await prisma.taskEvent.findMany({
            ...eventArgs,
            where: { ...where, id: { in: page.map(({ id }) => id) } },
          })
        : [];
      return [hydrated, total, page.length === takePlusOne] as const;
    }

    const [events, count, cursorHasMore] = cursor
      ? await readCursorPage(cursor)
      : await readPageWithTotal(
          prisma.taskEvent.findMany({ ...eventArgs, where, take: takePlusOne }),
        );

    const hasMore = cursorHasMore ?? events.length === takePlusOne;
    const pagedEvents = events.slice(0, take);
    const paginationMeta = createPaginationMeta(
      pagedEvents,
      count,
      take,
      hasMore,
      cursor,
    );

    return ok(
      c,
      z
        .array(taskEventSchema)
        .parse(
          (await withTaskEventTransactions(prisma, pagedEvents)).map((e) =>
            mapTaskEvent(e, { onBehalfOfOwner: true }),
          ),
        ),
      paginationMeta,
    );
  });
}
