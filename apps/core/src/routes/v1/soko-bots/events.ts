import { createRoute, z } from "@hono/zod-openapi";
import { TaskStatus } from "@sokosumi/database";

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
import { buildSokoBotScopeTaskWhere } from "@/helpers/task-visibility";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  isSharedSokoBotAuthContext,
  requireSokoBotAuthContext,
} from "@/middleware/auth";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";
import { taskEventSchema } from "@/schemas/task.schema";
import { taskEventApiInclude } from "@/types/task";

const route = createRoute({
  method: "get",
  path: "/me/events",
  operationId: "getMySokoBotTaskEvents",
  description: "List task events assigned to the authenticated Soko Bot",
  tags: ["Soko Bots"],
  request: { query: cursorPaginationQuerySchema },
  responses: {
    200: jsonPaginatedSuccessResponse(
      z.array(taskEventSchema),
      "Retrieve the authenticated Soko Bot's task events",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
  },
});

export function mountSokoBotEventRoutes(app: OpenAPIHonoWithAuth): void {
  app.openapi(route, async (c) => {
    const auth = requireSokoBotAuthContext(c.var.authContext);
    const query = c.req.valid("query");
    const { cursor, take } = parseCursorPagination(query);
    const takePlusOne = take + 1;
    // A shared bot sees only PUBLIC Tasks in its scope, even assigned ones.
    const scope = isSharedSokoBotAuthContext(auth)
      ? buildSokoBotScopeTaskWhere(auth)
      : {};
    const where = {
      task: {
        assigneeSokoBotId: auth.sokoBotId,
        workspaceId: auth.workspaceId,
        status: { not: TaskStatus.DRAFT },
        ...scope,
      },
    };
    const [events, count] = await prisma.$transaction([
      prisma.taskEvent.findMany({
        where,
        take: takePlusOne,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: taskEventReadInclude(taskEventApiInclude),
      }),
      prisma.taskEvent.count({ where }),
    ]);
    const hasMore = events.length === takePlusOne;
    const pagedEvents = events.slice(0, take);
    return ok(
      c,
      z
        .array(taskEventSchema)
        .parse(
          (await withTaskEventTransactions(prisma, pagedEvents)).map((event) =>
            mapTaskEvent(event),
          ),
        ),
      createPaginationMeta(pagedEvents, count, take, hasMore, cursor),
    );
  });
}
