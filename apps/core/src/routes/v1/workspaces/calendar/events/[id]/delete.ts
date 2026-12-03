import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import { SOKOSUMI_CALENDAR_ID } from "@/schemas/workspace-calendar.schema";
import {
  deleteCalendarEvent,
  deleteNativeCalendarEvent,
} from "@/services/calendar-events.service";
import { requireOwnConnection } from "../../connections/shared.js";
import { eventConnectionQuerySchema, eventParamsSchema } from "./shared.js";

const responseSchema = z.object({ ok: z.literal(true) });

const route = createRoute({
  method: "delete",
  path: "/calendar/events/{id}",
  description:
    "Delete an event from the caller's Sokosumi calendar or one of their own connected calendars (`connectionId` in the query). Guests are told. 403 with kind `calendar_write_scope` when the connection may only read.",
  tags: ["Workspaces"],
  request: { params: eventParamsSchema, query: eventConnectionQuerySchema },
  responses: {
    200: jsonSuccessResponse(responseSchema, "Deleted"),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const user = requireUserAuthContext(c.var.authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const { id } = c.req.valid("param");
    const { connectionId } = c.req.valid("query");
    if (connectionId === SOKOSUMI_CALENDAR_ID) {
      await deleteNativeCalendarEvent(workspace.workspaceId, user.userId, id);
      return ok(c, responseSchema.parse({ ok: true }));
    }
    const row = await requireOwnConnection(
      connectionId,
      workspace.workspaceId,
      user.userId,
    );
    await deleteCalendarEvent(row, id);
    return ok(c, responseSchema.parse({ ok: true }));
  });
}
