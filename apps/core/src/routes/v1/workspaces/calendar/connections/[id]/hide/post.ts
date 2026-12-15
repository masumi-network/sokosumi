import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  calendarConnectionSchema,
  hideCalendarEventRequestSchema,
} from "@/schemas/workspace-calendar.schema";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";
import {
  CONNECTION_SELECT,
  connectionDto,
  connectionParamsSchema,
  requireOwnConnection,
} from "../../shared.js";

const route = createRoute({
  method: "post",
  path: "/calendar/connections/{id}/hide",
  description:
    "Hide one event of the caller's own connected calendar from teammates, whatever the calendar's visibility. The owner still sees it.",
  tags: ["Workspaces"],
  request: {
    params: connectionParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: hideCalendarEventRequestSchema },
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
    const { eventId } = c.req.valid("json");
    const current = await requireOwnConnection(
      id,
      workspace.workspaceId,
      user.userId,
    );
    const row = await prisma.sokoBotIntegration.update({
      where: { id },
      data: {
        hiddenCalendarEventIds: [
          ...new Set([...current.hiddenCalendarEventIds, eventId]),
        ],
      },
      select: CONNECTION_SELECT,
    });
    connectedCalendarEvents.forget();
    const sync = await connectedCalendarEvents.syncStatus(user.userId, [
      row.id,
    ]);
    return ok(c, connectionDto(row, sync.get(row.id)));
  });
}
