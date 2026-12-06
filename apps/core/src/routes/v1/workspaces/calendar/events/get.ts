import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import { requireWorkspaceContext } from "@/middleware/workspace";
import {
  calendarEventSearchQuerySchema,
  meetingCalendarItemSchema,
} from "@/schemas/workspace-calendar.schema";
import { searchOwnMeetings } from "../read-meetings.js";

const route = createRoute({
  method: "get",
  path: "/calendar/events",
  description:
    "Search the caller's own Calendar events by title: their Sokosumi calendar and their connected Google or Outlook calendars, from 30 days back to 60 days ahead (up to 1,000 events per connected calendar). Upcoming events come first, soonest first, then past ones, latest first. Teammates' calendars are not searched.",
  tags: ["Workspaces"],
  request: { query: calendarEventSearchQuerySchema },
  responses: {
    200: jsonSuccessResponse(
      z.array(meetingCalendarItemSchema),
      "The caller's matching events",
    ),
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    422: jsonErrorResponse("Unprocessable Entity"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const user = requireUserAuthContext(c.var.authContext);
    const workspace = requireWorkspaceContext(c.var.workspaceContext);
    const { q, limit } = c.req.valid("query");
    return ok(
      c,
      await searchOwnMeetings(workspace.workspaceId, user.userId, q, limit),
    );
  });
}
