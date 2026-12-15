import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  calendarConnectionSchema,
  updateCalendarConnectionRequestSchema,
} from "@/schemas/workspace-calendar.schema";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";
import {
  CONNECTION_SELECT,
  connectionDto,
  connectionParamsSchema,
  requireOwnConnection,
} from "../shared.js";

const route = createRoute({
  method: "patch",
  path: "/calendar/connections/{id}",
  description:
    "Set what teammates see of one of the caller's own connected calendars (`calendarVisibility`: PRIVATE, BUSY or SHARED), or show a hidden event again (`unhideEventId`). Roles never override this: it is the person's choice.",
  tags: ["Workspaces"],
  request: {
    params: connectionParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: updateCalendarConnectionRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(calendarConnectionSchema, "The connection"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const user = requireUserAuthContext(c.var.authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const current = await requireOwnConnection(
      id,
      workspace.workspaceId,
      user.userId,
    );
    const row = await prisma.sokoBotIntegration.update({
      where: { id },
      data: {
        ...(body.calendarVisibility
          ? { calendarVisibility: body.calendarVisibility }
          : {}),
        ...(body.unhideEventId
          ? {
              hiddenCalendarEventIds: current.hiddenCalendarEventIds.filter(
                (eventId) => eventId !== body.unhideEventId,
              ),
            }
          : {}),
      },
      select: CONNECTION_SELECT,
    });
    // Teammates' next read must not serve the old visibility from the cache.
    connectedCalendarEvents.forget();
    const sync = await connectedCalendarEvents.syncStatus(user.userId, [
      row.id,
    ]);
    return ok(c, connectionDto(row, sync.get(row.id)));
  });
}
