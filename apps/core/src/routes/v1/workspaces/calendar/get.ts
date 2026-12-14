import { createRoute, z } from "@hono/zod-openapi";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import {
  type OpenAPIHonoWithAuth,
  withCoworkerContextHeaderParameters,
} from "@/lib/hono";
import {
  workspaceCalendarEntrySchema,
  workspaceCalendarPaginationSchema,
  workspaceCalendarQuerySchema,
} from "@/schemas/workspace-calendar.schema";

import { readCalendarRequest } from "./read-request.js";

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/calendar",
    description:
      "List the Calendar of the active workspace: Task Schedule Runs (planned ones and the ones that created their Task) and Queued Tasks, plus the features asked for with `types` (social, newsletter, contacts, marketing, sokoBot, leave, meetings). Every entry names its `person`; `collapse=day` folds a schedule's runs per day into one entry with `count`. With `meetings`, `meta.pagination.connectedCalendars` lists the connected calendars still loading or unreadable: their time is unknown, not free.",
    tags: ["Workspaces"],
    request: {
      query: workspaceCalendarQuerySchema,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        z.array(workspaceCalendarEntrySchema),
        "Active workspace Calendar items",
        undefined,
        workspaceCalendarPaginationSchema,
      ),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Not Found"),
      422: jsonErrorResponse("Unprocessable Entity"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { items, pagination } = await readCalendarRequest(
      c.var,
      c.req.valid("query"),
    );

    return ok(c, items, pagination);
  });
}
