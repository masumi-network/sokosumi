import { createRoute, z } from "@hono/zod-openapi";
import { TaskStatus } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";

import { requireCoworkerCapability } from "@/helpers/access-control";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import { hydrateCursorPage, readCursorPage } from "@/helpers/pagination";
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

    const where = {
      task: {
        assigneeId: authContext.coworkerId,
        status: { not: TaskStatus.DRAFT },
      },
    };

    function selectEvents(take: number, cursor: string | undefined) {
      if (!cursor)
        return prisma.taskEvent.findMany({
          where,
          take,
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { id: true },
        });

      const eventTable = sharedTable("taskEvent");
      // Prisma skips the first eligible row at or after the anchor, even when
      // the anchor's Task has moved out of the Coworker's assigned work.
      return prisma.$queryRaw<{ id: string }[]>`
          SELECT e.id
          FROM ${eventTable} e
          JOIN ${sharedTable("task")} t ON t.id = e."taskId"
          WHERE t."assigneeId" = ${authContext.coworkerId}
            AND t.status <> ${TaskStatus.DRAFT}::${sharedType("TaskStatus")}
            AND (e."createdAt", e.id) >= (
              SELECT anchor."createdAt", anchor.id
              FROM ${eventTable} anchor
              WHERE anchor.id = ${cursor}
            )
          ORDER BY e."createdAt" ASC, e.id ASC
          LIMIT ${take} OFFSET 1
        `;
    }

    const { data, pagination } = await readCursorPage(queryParams, {
      readWithTotal: async (take, cursor) => {
        const selection = selectEvents(take, cursor);
        if (queryParams.includeTotal === "false") {
          return [await selection, null] as const;
        }
        return prisma.$transaction(
          [selection, prisma.taskEvent.count({ where })],
          { isolationLevel: "RepeatableRead" },
        );
      },
      mapPage: async (page) => {
        const events = await hydrateCursorPage(
          page.map(({ id }) => id),
          (ids) =>
            prisma.taskEvent.findMany({
              where: { ...where, id: { in: ids } },
              include: taskEventReadInclude(taskEventApiInclude),
            }),
        );
        return z
          .array(taskEventSchema)
          .parse(
            (await withTaskEventTransactions(prisma, events)).map((event) =>
              mapTaskEvent(event, { onBehalfOfOwner: true }),
            ),
          );
      },
    });
    return ok(c, data, pagination);
  });
}
