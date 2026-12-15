import { createRoute } from "@hono/zod-openapi";
import { notFound, tooManyRequests } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { calendarSyncSchema } from "@/schemas/workspace-calendar.schema";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";
import {
  connectionParamsSchema,
  requireOwnConnection,
  syncDto,
} from "../../shared.js";

const route = createRoute({
  method: "post",
  path: "/calendar/connections/{id}/refresh",
  description:
    "Sync one of the caller's own connected calendars now instead of at the next 15-minute sync. Answers at once with the sync's state; open Calendars update when it lands. One press per calendar per minute: a press inside that minute answers 429 with retryAfterSeconds. 404 while calendar sync is off.",
  tags: ["Workspaces"],
  request: { params: connectionParamsSchema },
  responses: {
    202: jsonSuccessResponse(calendarSyncSchema, "The sync started"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
    429: jsonErrorResponse("Too Many Requests"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const user = requireUserAuthContext(c.var.authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const { id } = c.req.valid("param");
    // A teammate's calendar is not theirs to refresh: 404, as for the others.
    await requireOwnConnection(id, workspace.workspaceId, user.userId);
    const result = await connectedCalendarEvents.refresh(id);
    if (!result) throw notFound("Calendar sync is off");
    if (!result.refreshed)
      throw tooManyRequests("This calendar was refreshed a moment ago", {
        retryAfterSeconds: result.retryAfterSeconds,
      });
    return c.json(
      {
        data: syncDto(result.status),
        meta: {
          timestamp: new Date().toISOString(),
          requestId: c.var.requestId,
        },
      },
      202,
    );
  });
}
