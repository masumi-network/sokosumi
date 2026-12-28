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
import { readCalendarRequest } from "@/routes/v1/workspaces/calendar/read-request";
import {
  projectCalendarQuerySchema,
  workspaceCalendarEntrySchema,
} from "@/schemas/workspace-calendar.schema";

const paramsSchema = z.object({
  id: z
    .string()
    .uuid()
    .openapi({
      param: { name: "id", in: "path" },
      example: "22222222-2222-7222-8222-222222222222",
    }),
});

const route = withCoworkerContextHeaderParameters(
  createRoute({
    method: "get",
    path: "/{id}/calendar",
    description:
      "List the Calendar of a Project: Task Schedule Runs (planned ones and the ones that created their Task) and Queued Tasks, plus the features asked for with `types`",
    tags: ["Projects"],
    request: {
      params: paramsSchema,
      query: projectCalendarQuerySchema,
    },
    responses: {
      200: jsonPaginatedSuccessResponse(
        z.array(workspaceCalendarEntrySchema),
        "Project Calendar items",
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
      c.req.valid("param").id,
    );

    return ok(c, items, pagination);
  });
}
