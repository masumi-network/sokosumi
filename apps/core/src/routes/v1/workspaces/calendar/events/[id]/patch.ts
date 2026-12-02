import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  calendarEventWriteResultSchema,
  updateCalendarEventRequestSchema,
} from "@/schemas/workspace-calendar.schema";
import { updateCalendarEvent } from "@/services/calendar-events.service";
import { requireOwnConnection } from "../../connections/shared.js";
import { eventParamsSchema } from "./shared.js";

const route = createRoute({
  method: "patch",
  path: "/calendar/events/{id}",
  description:
    "Change the title, times, guests, place or notes of an event in one of the caller's own connected calendars. 403 with kind `calendar_write_scope` when the connection may only read.",
  tags: ["Workspaces"],
  request: {
    params: eventParamsSchema,
    body: {
      required: true,
      content: {
        "application/json": { schema: updateCalendarEventRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(calendarEventWriteResultSchema, "The event"),
    400: jsonErrorResponse("Bad Request"),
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
    const row = await requireOwnConnection(
      body.connectionId,
      workspace.workspaceId,
      user.userId,
    );
    return ok(c, await updateCalendarEvent(row, id, body));
  });
}
