import { createRoute } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  calendarEventWriteResultSchema,
  createCalendarEventRequestSchema,
} from "@/schemas/workspace-calendar.schema";
import { createCalendarEvent } from "@/services/calendar-events.service";
import { requireOwnConnection } from "../connections/shared.js";

const route = createRoute({
  method: "post",
  path: "/calendar/events",
  description:
    "Create an event in one of the caller's own connected calendars (Google or Outlook) through that connection. Adds a Meet or Teams link unless `conference` is false. A connection without write scope answers 403 with kind `calendar_write_scope`: reconnect it.",
  tags: ["Workspaces"],
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: createCalendarEventRequestSchema },
      },
    },
  },
  responses: {
    200: jsonSuccessResponse(calendarEventWriteResultSchema, "The new event"),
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
    const body = c.req.valid("json");
    const row = await requireOwnConnection(
      body.connectionId,
      workspace.workspaceId,
      user.userId,
    );
    return ok(c, await createCalendarEvent(row, body));
  });
}
